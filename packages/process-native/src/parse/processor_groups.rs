//! The processor times of Windows processor groups. A machine with more than 64 logical processors
//! has several groups.

/// The times of one group since the system started. The kernel time includes the idle time.
#[derive(Clone, Copy, Debug)]
pub(crate) struct GroupTimes {
  pub(crate) idle: u64,
  pub(crate) kernel: u64,
  pub(crate) user: u64,
}

/// The busy and total time of all groups. Each group adds the time of its own processors, so a
/// larger group counts more.
pub(crate) fn sum_group_times(groups: &[GroupTimes]) -> (u64, u64) {
  groups.iter().fold((0, 0), |(busy, total), group| {
    let time = group.kernel + group.user;
    (busy + time.saturating_sub(group.idle), total + time)
  })
}

/// The affinity mask of all processors of a group, which holds 64 at most.
pub(crate) fn group_mask(processors: u32) -> usize {
  1_usize.checked_shl(processors).map_or(usize::MAX, |bit| bit - 1)
}

#[cfg(test)]
mod tests {
  use super::{GroupTimes, group_mask, sum_group_times};

  #[test]
  fn counts_the_load_of_every_group() {
    let idle = GroupTimes {
      idle: 6_400,
      kernel: 6_400,
      user: 0,
    };
    let busy = GroupTimes {
      idle: 0,
      kernel: 600,
      user: 2_600,
    };
    assert_eq!(sum_group_times(&[idle]), (0, 6_400));
    assert_eq!(sum_group_times(&[idle, busy]), (3_200, 9_600));
  }

  #[test]
  fn masks_the_processors_of_a_group() {
    assert_eq!(group_mask(1), 1);
    assert_eq!(group_mask(6), 0b11_1111);
    assert_eq!(group_mask(usize::BITS), usize::MAX);
  }
}
