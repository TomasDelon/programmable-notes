use serde::{Deserialize, Serialize};
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CopyAction {
    Publish,
    Inspect,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CopyContents {
    #[serde(rename = "not-dispatched")]
    NotDispatched,
    Refused,
    Match,
    Different,
    Absent,
    Unavailable,
}
#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum CopyOutcome {
    Created { durability_warning: bool },
    Refused { code: CopyRefusal },
    Uncertain,
    Inspected { contents: CopyContents },
}
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CopyRefusal {
    Rejected,
    Conflict,
    Io,
}
