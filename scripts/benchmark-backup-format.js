"use strict";

// Temporary CI compatibility while the repository manifest and workflow are
// still reserved by another candidate. Portable backup codecs are retired.
process.stdout.write("BACKUP_SIZE_BENCHMARK " + JSON.stringify({
  retired: true,
  reason: "Portable backup formats are no longer part of the single-phone wallet."
}) + "\n");
