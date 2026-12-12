"use strict";
const zlib = require("node:zlib");
const domain = require("../js/domain.js");
const denominations = [1000,500,200,100,50,20,10,5,1];
function syntheticRecord(id, index) {
  return {
    id,
    date: "2026-12-" + String(index % 28 + 1).padStart(2, "0"),
    description: "Synthetic transfer " + (index % 9),
    imported: index % 3 === 0,
    createdAt: "2026-12-12T00:00:00.000Z",
    ...(index % 3 === 0 ? { sourceRow: index + 2, sourceNetAmount: 0 } : {}),
    entries: [
      { account: index % 2 ? "Wallet" : "Travel envelope", counts: [0,0,0,0,1,0,0,0,0], digital: 12.34, amount: 62.34, sourceAmount: 62.34 },
      { account: "Bank", counts: [0,0,0,0,0,0,-5,0,0], digital: -12.34, amount: -62.34, sourceAmount: -62.34 }
    ]
  };
}
const records = Array.from({ length: 1000 }, (_, index) => syntheticRecord("benchmark-" + index, index));
const prettyV1 = JSON.stringify({ app: "Wallet Money Tracker", version: 1, exportedAt: "2026-12-12T00:00:00.000Z", transactions: records }, null, 2);
const compactV2 = JSON.stringify(domain.createBackupV2(records, "2026-12-12T00:00:00.000Z", denominations));
const gzipV2 = zlib.gzipSync(Buffer.from(compactV2));
const result = {
  transactions: records.length,
  prettyV1JsonBytes: Buffer.byteLength(prettyV1),
  compactV2JsonBytes: Buffer.byteLength(compactV2),
  gzipV2Bytes: gzipV2.byteLength,
  compactReductionPercent: Number((100 * (1 - Buffer.byteLength(compactV2) / Buffer.byteLength(prettyV1))).toFixed(1)),
  gzipReductionPercent: Number((100 * (1 - gzipV2.byteLength / Buffer.byteLength(prettyV1))).toFixed(1))
};
process.stdout.write("BACKUP_SIZE_BENCHMARK " + JSON.stringify(result) + "\n");
