//! Trusted host-to-child view updates. Document JavaScript never writes this stream.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const MAX_VIEWS: usize = 16;
pub const MAX_CONTENT_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_WIRE_BYTES: usize = preview_policy::MAX_HTML_BYTES;
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Update {
    pub version: u8,
    pub generation: u64,
    pub sequence: u64,
    pub changes: Vec<Change>,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Attach {
        id: u32,
        xid: u64,
        html: String,
        width: u32,
        height: u32,
    },
    Detach {
        id: u32,
    },
}
pub fn decode(bytes: &[u8]) -> Result<Update, String> {
    if bytes.len() > MAX_WIRE_BYTES {
        return Err("Inline update exceeds transport budget".into());
    }
    serde_json::from_slice(bytes).map_err(|_| "Invalid inline update".into())
}
pub fn encode(update: &Update) -> Result<Vec<u8>, String> {
    let bytes = serde_json::to_vec(update).map_err(|_| "Inline update unavailable")?;
    if bytes.len() > MAX_WIRE_BYTES {
        return Err("Inline update exceeds transport budget".into());
    }
    Ok(bytes)
}
#[derive(Clone)]
struct View {
    xid: u64,
    bytes: usize,
}
#[derive(Clone, Default)]
pub struct Registry {
    generation: u64,
    sequence: u64,
    highest_id: u32,
    bytes: usize,
    views: BTreeMap<u32, View>,
}
impl Registry {
    /// Validate the complete update before mutating state or calling any GTK API.
    /// On any error the child retires the stream; it never searches for a new boundary.
    pub fn accept(&mut self, update: &Update) -> Result<(), String> {
        if update.version != 1
            || update.generation == 0
            || (self.generation != 0 && update.generation != self.generation)
            || self.sequence.checked_add(1) != Some(update.sequence)
            || (self.sequence == 0 && !update.changes.is_empty())
            || update.changes.len() > MAX_VIEWS * 2
        {
            return Err("Invalid inline update identity".into());
        }
        let mut next = self.clone();
        for change in &update.changes {
            match change {
                Change::Attach {
                    id,
                    xid,
                    html,
                    width,
                    height,
                } => {
                    if *id <= next.highest_id
                        || *xid == 0
                        || *xid > u32::MAX as u64
                        || html.is_empty()
                        || html.len() > MAX_CONTENT_BYTES
                        || *width == 0
                        || *height == 0
                        || *width > 16384
                        || *height > 16384
                        || next.views.len() >= MAX_VIEWS
                        || next.views.values().any(|view| view.xid == *xid)
                        || next
                            .bytes
                            .checked_add(html.len())
                            .is_none_or(|bytes| bytes > MAX_CONTENT_BYTES)
                    {
                        return Err("Invalid inline view or aggregate budget".into());
                    }
                    next.highest_id = *id;
                    next.bytes += html.len();
                    next.views.insert(
                        *id,
                        View {
                            xid: *xid,
                            bytes: html.len(),
                        },
                    );
                }
                Change::Detach { id } => {
                    let view = next.views.remove(id).ok_or("Inline view is not active")?;
                    next.bytes -= view.bytes;
                }
            }
        }
        next.generation = update.generation;
        next.sequence = update.sequence;
        *self = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn hello() -> Update {
        Update {
            version: 1,
            generation: 7,
            sequence: 1,
            changes: vec![],
        }
    }
    fn attach(id: u32, xid: u64, html: &str) -> Change {
        Change::Attach {
            id,
            xid,
            html: html.into(),
            width: 300,
            height: 120,
        }
    }
    fn update(sequence: u64, changes: Vec<Change>) -> Update {
        Update {
            sequence,
            changes,
            ..hello()
        }
    }
    #[test]
    fn snapshots_keep_siblings_and_enforce_one_generation_and_exact_sequence() {
        let mut state = Registry::default();
        state.accept(&hello()).unwrap();
        state
            .accept(&update(
                2,
                vec![attach(1, 100, "counter"), attach(2, 101, "field")],
            ))
            .unwrap();
        assert_eq!(state.views.len(), 2);
        assert_eq!(state.bytes, 12);
        for invalid in [
            update(2, vec![]),
            update(4, vec![]),
            Update {
                generation: 8,
                ..update(3, vec![])
            },
        ] {
            assert!(state.accept(&invalid).is_err());
            assert_eq!(state.sequence, 2);
        }
        state
            .accept(&update(3, vec![Change::Detach { id: 1 }]))
            .unwrap();
        assert_eq!(state.views.len(), 1);
        assert_eq!(state.bytes, 5);
        assert!(state
            .accept(&update(4, vec![attach(1, 102, "retired")]))
            .is_err());
        state
            .accept(&update(4, vec![attach(3, 102, "replacement")]))
            .unwrap();
    }
    #[test]
    fn malformed_or_oversized_updates_never_partially_apply() {
        let mut state = Registry::default();
        for invalid in [
            Update {
                version: 2,
                ..hello()
            },
            Update {
                generation: 0,
                ..hello()
            },
            update(1, vec![attach(1, 100, "no initial payload")]),
            update(2, vec![]),
        ] {
            assert!(state.accept(&invalid).is_err());
            assert_eq!(state.sequence, 0);
        }
        state.accept(&hello()).unwrap();
        for invalid in [
            update(2, vec![attach(0, 100, "x")]),
            update(2, vec![attach(1, 0, "x")]),
            update(2, vec![attach(1, u64::MAX, "x")]),
            update(2, vec![attach(1, 100, "")]),
            update(2, vec![attach(1, 100, "x"), attach(2, 100, "y")]),
            update(2, vec![attach(1, 100, "x"), Change::Detach { id: 99 }]),
            update(2, vec![attach(1, 100, &"x".repeat(MAX_CONTENT_BYTES + 1))]),
            update(
                2,
                (1..=MAX_VIEWS + 1)
                    .map(|id| attach(id as u32, 100 + id as u64, "x"))
                    .collect(),
            ),
        ] {
            assert!(state.accept(&invalid).is_err());
            assert_eq!(state.sequence, 1);
            assert_eq!(state.views.len(), 0);
            assert_eq!(state.bytes, 0);
        }
        let mut bad = attach(1, 100, "x");
        if let Change::Attach { width, .. } = &mut bad {
            *width = 16385;
        }
        assert!(state.accept(&update(2, vec![bad])).is_err());
        state
            .accept(&update(
                2,
                vec![attach(1, 100, &"a".repeat(MAX_CONTENT_BYTES / 2))],
            ))
            .unwrap();
        assert!(state
            .accept(&update(
                3,
                vec![attach(2, 101, &"b".repeat(MAX_CONTENT_BYTES / 2 + 1))]
            ))
            .is_err());
        assert_eq!(state.bytes, MAX_CONTENT_BYTES / 2);
    }
    #[test]
    fn decoding_is_closed_and_wire_size_is_bounded() {
        let encoded = encode(&hello()).unwrap();
        let decoded = decode(&encoded).unwrap();
        assert_eq!(decoded.sequence, 1);
        for raw in [
            br#"{"version":1,"generation":7,"sequence":1,"changes":[],"command":"save"}"#
                .as_slice(),
            b"[]",
            b"null",
            b"\xff",
            b"{}",
        ] {
            assert!(decode(raw).is_err());
        }
        assert!(decode(&vec![b' '; MAX_WIRE_BYTES + 1]).is_err());
        // Escaping can make a valid content size exceed the wire budget.
        assert!(encode(&update(
            2,
            vec![attach(1, 100, &"\0".repeat(MAX_CONTENT_BYTES / 2))]
        ))
        .is_err());
    }
}
