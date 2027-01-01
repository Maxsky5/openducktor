//! The Linux files `/proc/stat`, `/proc/meminfo`, and `/proc/pressure/memory`, as `proc_stat(5)`,
//! `proc_meminfo(5)`, and the kernel guide "PSI - Pressure Stall Information" describe them.

/// The busy and total time of all processors from the `cpu` line of `/proc/stat`.
pub(crate) fn parse_cpu_ticks(content: &str) -> Option<(u64, u64)> {
  let line = content.lines().find(|line| line.starts_with("cpu "))?;
  // user, nice, system, idle, iowait, irq, softirq, steal. The guest times are part of user and nice.
  let ticks: Vec<u64> = line
    .split_ascii_whitespace()
    .skip(1)
    .take(8)
    .map(|field| field.parse().ok())
    .collect::<Option<_>>()?;
  let total: u64 = ticks.iter().sum();
  let idle = ticks.get(3)? + ticks.get(4)?;
  Some((total - idle, total))
}

/// The bytes of one `/proc/meminfo` field. The file counts in units of 1024 bytes.
pub(crate) fn parse_meminfo(content: &str, field: &str) -> Option<u64> {
  let value = content
    .lines()
    .find_map(|line| line.strip_prefix(field)?.strip_prefix(':'))?;
  let kilobytes: u64 = value.trim().strip_suffix("kB")?.trim().parse().ok()?;
  kilobytes.checked_mul(1024)
}

/// The `avg10` value of the `full` line of `/proc/pressure/memory`.
pub(crate) fn parse_full_avg10(content: &str) -> Option<f64> {
  content
    .lines()
    .find_map(|line| line.strip_prefix("full "))?
    .split_ascii_whitespace()
    .find_map(|field| field.strip_prefix("avg10="))?
    .parse()
    .ok()
}

#[cfg(test)]
mod tests {
  use super::{parse_cpu_ticks, parse_full_avg10, parse_meminfo};

  #[test]
  fn counts_idle_and_io_wait_as_free_time() {
    let stat = "cpu  100 10 50 800 20 5 5 10 40 0\ncpu0 1 1 1 1 1 1 1 1 1 1\n";
    assert_eq!(parse_cpu_ticks(stat), Some((180, 1000)));
    assert_eq!(parse_cpu_ticks("cpu0 1 1 1 1 1 1 1 1"), None);
    assert_eq!(parse_cpu_ticks("cpu  1 2 x 4 5 6 7 8"), None);
  }

  #[test]
  fn reads_memory_fields_in_bytes() {
    let info = "MemTotal:       16309004 kB\nMemFree:  12 kB\nMemAvailable:    9513796 kB\n";
    assert_eq!(parse_meminfo(info, "MemAvailable"), Some(9_513_796 * 1024));
    assert_eq!(parse_meminfo(info, "Mem"), None);
  }

  #[test]
  fn reads_the_full_pressure_of_ten_seconds() {
    let pressure = "some avg10=3.20 avg60=5.26 avg300=1.84 total=17\nfull avg10=1.69 avg60=2.98 avg300=1.10 total=11\n";
    assert_eq!(parse_full_avg10(pressure), Some(1.69));
    assert_eq!(
      parse_full_avg10("some avg10=3.20 avg60=5.26 avg300=1.84 total=17\n"),
      None
    );
  }
}
