//! One fixed diagnostic session. Retired callbacks cannot revive or stop a new unit.
use std::time::Instant;
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Phase {
    Idle,
    Starting,
    Running,
    Stopping,
    Uncertain,
}
pub struct Session {
    pub generation: u64,
    pub sequence: u64,
    pub phase: Phase,
    pub heartbeat: Instant,
    pub rect: Option<[f64; 6]>,
}
impl Default for Session {
    fn default() -> Self {
        Self {
            generation: 0,
            sequence: 0,
            phase: Phase::Idle,
            heartbeat: Instant::now(),
            rect: None,
        }
    }
}
impl Session {
    pub fn begin(&mut self, generation: u64) -> Result<(), String> {
        if self.phase != Phase::Idle || generation <= self.generation {
            return Err("Fixed fixture is busy or generation is retired".into());
        }
        self.generation = generation;
        self.sequence = 0;
        self.phase = Phase::Starting;
        self.rect = None;
        self.heartbeat = Instant::now();
        Ok(())
    }
    pub fn layout(
        &mut self,
        generation: u64,
        sequence: u64,
        rect: Option<[f64; 6]>,
    ) -> Result<(), String> {
        if generation != self.generation
            || sequence <= self.sequence
            || !matches!(self.phase, Phase::Starting | Phase::Running)
        {
            return Err("Retired fixed layout".into());
        }
        self.sequence = sequence;
        self.rect = rect;
        self.heartbeat = Instant::now();
        Ok(())
    }
    pub fn finish_start(&mut self, generation: u64, success: bool) {
        if self.generation == generation && self.phase == Phase::Starting {
            self.phase = if success {
                Phase::Running
            } else {
                Phase::Uncertain
            };
        }
    }
    pub fn stop(&mut self, generation: u64) -> Result<bool, String> {
        if generation != self.generation {
            return Err("Retired fixed Stop".into());
        }
        if self.phase == Phase::Idle {
            return Ok(false);
        }
        if self.phase == Phase::Stopping {
            return Err("Fixed Stop already pending".into());
        }
        self.phase = Phase::Stopping;
        self.rect = None;
        Ok(true)
    }
    pub fn finish_stop(&mut self, generation: u64, success: bool) {
        if generation == self.generation && self.phase == Phase::Stopping {
            self.phase = if success {
                Phase::Idle
            } else {
                Phase::Uncertain
            };
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stop_during_admission_blocks_replacement_and_late_start() {
        let mut session = Session::default();
        session.begin(1).unwrap();
        session.layout(1, 1, Some([1.0; 6])).unwrap();
        assert!(session.stop(1).unwrap());
        assert_eq!(session.rect, None);
        assert!(session.begin(2).is_err());
        assert!(session.stop(1).is_err());
        session.finish_start(1, true);
        assert_eq!(session.phase, Phase::Stopping);
        assert!(session.layout(1, 2, Some([1.0; 6])).is_err());
        session.finish_stop(1, true);
        session.begin(2).unwrap();
        session.finish_start(2, true);
        session.finish_stop(1, true);
        assert_eq!(session.phase, Phase::Running);
        assert!(session.stop(1).is_err());
        assert!(session.layout(1, 999, None).is_err());
    }
    #[test]
    fn failed_cleanup_requires_same_generation_retry_and_confirmed_ack() {
        let mut session = Session::default();
        session.begin(10).unwrap();
        session.finish_start(10, false);
        assert_eq!(session.phase, Phase::Uncertain);
        assert!(session.begin(11).is_err());
        assert!(session.stop(10).unwrap());
        session.finish_stop(10, false);
        assert!(session.begin(11).is_err());
        assert!(session.stop(10).unwrap());
        session.finish_stop(10, true);
        assert!(!session.stop(10).unwrap());
        assert!(session.begin(10).is_err());
        session.begin(11).unwrap();
    }
    #[test]
    fn repeated_layout_cannot_rearm_a_hidden_slot() {
        let mut session = Session::default();
        session.begin(1).unwrap();
        session.layout(1, 2, None).unwrap();
        assert!(session.layout(1, 1, Some([1.0; 6])).is_err());
        assert!(session.layout(1, 2, Some([1.0; 6])).is_err());
        assert_eq!(session.rect, None);
    }
}
