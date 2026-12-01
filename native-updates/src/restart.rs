//! PackageKit transaction identity and restart reconciliation. Inspection never
//! re-dispatches, cancels, or installs anything, even if the recorded job vanished.
use super::{
    attempt::{hash, Record, Result, Store, Terminal, ERROR},
    check_size, ensure_newer_installed, installed_version, run_transaction, Installation,
    RestartState, TRANSACTION_TIMING,
};
use futures_util::StreamExt;
use std::{future::Future, path::PathBuf, time::Duration};
use zbus::{zvariant::OwnedObjectPath, Connection, Proxy};

const SERVICE: &str = "org.freedesktop.PackageKit";
const MANAGER: &str = "/org/freedesktop/PackageKit";
const TRANSACTION: &str = "org.freedesktop.PackageKit.Transaction";
const INSTALL_FILES: u32 = 10;
const HISTORY_LIMIT: u32 = 64;

async fn system_bus() -> Result<Connection> {
    let builder = zbus::connection::Builder::system()
        .map_err(|_| ERROR)?
        .method_timeout(TRANSACTION_TIMING.method);
    tokio::time::timeout(TRANSACTION_TIMING.method, builder.build())
        .await
        .map_err(|_| ERROR)?
        .map_err(|_| ERROR.into())
}
async fn daemon_owner(connection: &Connection) -> Result<String> {
    let proxy = zbus::fdo::DBusProxy::new(connection)
        .await
        .map_err(|_| ERROR)?;
    Ok(proxy
        .get_name_owner(SERVICE.try_into().map_err(|_| ERROR)?)
        .await
        .map_err(|_| ERROR)?
        .to_string())
}
async fn manager<'a>(connection: &'a Connection, destination: &'a str) -> Result<Proxy<'a>> {
    Proxy::new(connection, destination, MANAGER, SERVICE)
        .await
        .map_err(|_| ERROR.into())
}
async fn job<'a>(
    connection: &'a Connection,
    destination: &'a str,
    path: &'a str,
) -> Result<Proxy<'a>> {
    Proxy::new(connection, destination, path, TRANSACTION)
        .await
        .map_err(|_| ERROR.into())
}
pub async fn install_with_packagekit(
    bytes: Vec<u8>,
    expected: String,
    app_data: PathBuf,
    running: String,
) -> Result<Installation> {
    if !super::package_handoff_available() {
        return Err("Verified package handoff to the system installer is unavailable.".into());
    }
    check_size(0, bytes.len())?;
    let candidate = expected.clone();
    let (store, before, digest) = tokio::task::spawn_blocking(move || -> Result<_> {
        let store = Store::open(&app_data, true)?.ok_or(ERROR)?;
        store.stage(&bytes)?;
        let digest = hash(&bytes);
        store.inspect_package(&digest, &candidate)?;
        let before = installed_version()?;
        ensure_newer_installed(&candidate, &before)?;
        Ok((store, before, digest))
    })
    .await
    .map_err(|_| ERROR)??;
    let connection = system_bus().await?;
    // Activate on explicit install, then bind creation + dispatch to a unique bus owner.
    let _: Vec<OwnedObjectPath> = manager(&connection, SERVICE)
        .await?
        .call("GetTransactionList", &())
        .await
        .map_err(|_| ERROR)?;
    let owner = daemon_owner(&connection).await?;
    let manager = manager(&connection, &owner).await?;
    let path: OwnedObjectPath = manager
        .call("CreateTransaction", &())
        .await
        .map_err(|_| ERROR)?;
    let transaction = job(&connection, &owner, path.as_str()).await?;
    let mut record = Record {
        schema: 1,
        attempt: uuid::Uuid::new_v4().to_string(),
        uid: unsafe { libc::geteuid() },
        bus_id: connection.server_guid().as_str().to_owned(),
        daemon_owner: owner.clone(),
        transaction: path.to_string(),
        before,
        running,
        expected,
        digest,
        terminal: None,
    };
    let filenames = vec![store.package_path().to_str().ok_or(ERROR)?.to_owned()];
    let mut armed = false;
    let result = run_transaction(&transaction, filenames, TRANSACTION_TIMING, || {
        store.verify_stage(&record)?;
        store.save(&record)?;
        armed = true;
        Ok(())
    })
    .await;
    if !armed {
        return result;
    }
    let observed = tokio::task::spawn_blocking(installed_version)
        .await
        .ok()
        .and_then(std::result::Result::ok);
    finish_installation(&store, &mut record, result, observed.as_deref())
}

fn finish_installation(
    store: &Store,
    record: &mut Record,
    result: Result<Installation>,
    observed: Option<&str>,
) -> Result<Installation> {
    let terminal = match (&result, observed) {
        (Ok(Installation::Installed), Some(version)) if version == record.expected => {
            Terminal::Installed
        }
        (Ok(Installation::Cancelled), Some(version)) | (Err(_), Some(version))
            if version == record.before =>
        {
            Terminal::Previous
        }
        _ => return Ok(Installation::Unconfirmed),
    };
    record.terminal = Some(terminal);
    if store.save(record).is_err()
        || (terminal == Terminal::Previous && store.retire(record).is_err())
    {
        return Ok(Installation::Unconfirmed);
    }
    result
}

async fn historical(
    manager: &Proxy<'_>,
    connection: &Connection,
    record: &Record,
) -> Result<Option<Terminal>> {
    // This is a separate query-only PackageKit transaction, never the job being inspected.
    let query_path: OwnedObjectPath = manager
        .call("CreateTransaction", &())
        .await
        .map_err(|_| ERROR)?;
    let query = job(connection, &record.daemon_owner, query_path.as_str()).await?;
    let mut signals = query.receive_all_signals().await.map_err(|_| ERROR)?;
    let _: () = query
        .call("GetOldTransactions", &(HISTORY_LIMIT,))
        .await
        .map_err(|_| ERROR)?;
    let mut match_result = None;
    let mut records = 0;
    for _ in 0..256 {
        let msg = signals.next().await.ok_or(ERROR)?;
        match msg.header().member().map(|v| v.as_str()) {
            Some("Transaction") => {
                records += 1;
                if records > HISTORY_LIMIT {
                    return Ok(None);
                }
                let (path, _, success, role, _, _, uid, _): (
                    OwnedObjectPath,
                    &str,
                    bool,
                    u32,
                    u32,
                    &str,
                    u32,
                    &str,
                ) = msg.body().deserialize().map_err(|_| ERROR)?;
                if path.as_str() == record.transaction {
                    if match_result.is_some() || role != INSTALL_FILES || uid != record.uid {
                        return Ok(None);
                    }
                    match_result = Some(if success {
                        Terminal::Installed
                    } else {
                        Terminal::Previous
                    });
                }
            }
            Some("Finished") => {
                let (exit, _): (u32, u32) = msg.body().deserialize().map_err(|_| ERROR)?;
                return Ok(if exit == 1 { match_result } else { None });
            }
            _ => (),
        }
    }
    Ok(None)
}
async fn observe(connection: &Connection, record: &Record) -> Result<Option<Terminal>> {
    if connection.server_guid().as_str() != record.bus_id
        || daemon_owner(connection).await? != record.daemon_owner
    {
        return Ok(None);
    }
    let manager = manager(connection, &record.daemon_owner).await?;
    let transaction = job(connection, &record.daemon_owner, &record.transaction).await?;
    let mut finished = transaction
        .receive_signal("Finished")
        .await
        .map_err(|_| ERROR)?;
    let active: Vec<OwnedObjectPath> = manager
        .call("GetTransactionList", &())
        .await
        .map_err(|_| ERROR)?;
    if !active
        .iter()
        .any(|path| path.as_str() == record.transaction)
    {
        return historical(&manager, connection, record).await;
    }
    if transaction
        .get_property::<u32>("Uid")
        .await
        .map_err(|_| ERROR)?
        != record.uid
        || transaction
            .get_property::<u32>("Role")
            .await
            .map_err(|_| ERROR)?
            != INSTALL_FILES
    {
        return Ok(None);
    }
    let Some(msg) = finished.next().await else {
        return Ok(None);
    };
    let (exit, _): (u32, u32) = msg.body().deserialize().map_err(|_| ERROR)?;
    Ok(match exit {
        1 => Some(Terminal::Installed),
        2 | 3 | 9 => Some(Terminal::Previous),
        _ => None,
    })
}

pub async fn reconcile_interrupted(app_data: PathBuf, running: String) -> RestartState {
    reconcile_with(
        app_data,
        running,
        |record| async move { observe(&system_bus().await?, &record).await },
        installed_version,
    )
    .await
    .unwrap_or(RestartState::Unconfirmed)
}

async fn reconcile_with<F: Future<Output = Result<Option<Terminal>>>>(
    app_data: PathBuf,
    running: String,
    observe_terminal: impl FnOnce(Record) -> F,
    read_installed: impl FnOnce() -> Result<String> + Send + 'static,
) -> Result<RestartState> {
    let store = match Store::open(&app_data, false)
        .map_err(|_| "Could not open the update state directory.")?
    {
        Some(store) => store,
        None => return Ok(RestartState::Clear),
    };
    let record = match store
        .record()
        .map_err(|_| "Could not read the update intent.")?
    {
        Some(record) => record,
        None => return Ok(RestartState::Clear),
    };
    let (store, record) = tokio::task::spawn_blocking(move || -> Result<_> {
        ensure_newer_installed(&record.expected, &record.before)?;
        store
            .inspect_package(&record.digest, &record.expected)
            .map_err(|_| "Could not verify staged package identity.")?;
        Ok((store, record))
    })
    .await
    .map_err(|_| ERROR)??;
    // A cached terminal outcome belongs to the writable local record.
    // Recovery always requires independent PackageKit confirmation.
    let terminal = tokio::time::timeout(Duration::from_secs(5), observe_terminal(record.clone()))
        .await
        .map_err(|_| "Transaction inspection exceeded its deadline.")?
        .map_err(|_| "Could not inspect transaction history.")?;
    let Some(terminal) = terminal else {
        return Ok(RestartState::Unconfirmed);
    };
    if record.terminal.is_some_and(|previous| previous != terminal) {
        return Ok(RestartState::Unconfirmed);
    }
    let installed = tokio::task::spawn_blocking(read_installed)
        .await
        .map_err(|_| ERROR)??;
    if !record.matches_installation(terminal, &installed, &running) {
        return Ok(RestartState::Unconfirmed);
    }
    store
        .retire(&record)
        .map_err(|_| "Could not retire the confirmed update intent.")?;
    Ok(match terminal {
        Terminal::Installed => RestartState::Installed,
        Terminal::Previous => RestartState::Previous,
    })
}

#[cfg(test)]
mod interrupted_update;
