const BYTE_UNITS = [
  { size: 1_000_000_000, unit: "GB" },
  { size: 1_000_000, unit: "MB" },
  { size: 1_000, unit: "KB" },
] as const;

const sizeFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** A byte count in decimal units, such as `1.5 MB`. */
export const formatBytes = (bytes: number): string => {
  const unit = BYTE_UNITS.find((candidate) => bytes >= candidate.size);
  if (!unit) return `${bytes} B`;
  return `${sizeFormat.format(bytes / unit.size)} ${unit.unit}`;
};
