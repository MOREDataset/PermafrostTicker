import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHeader, parseRecords, listingNames, qc, splitCsv } from "../worker/toa5.js";

const HEAD = [
  '"TOA5","DBNF22","CR1000X","12345","CR1000X.Std.06","CPU:DBNF22.CR1X","1234","QtrHrly"',
  '"TIMESTAMP","RECORD","AirT_Primary_C","RH","SoilT_1_C","SoilT_2_C","SoilT_3_C","SoilT_4_C","SoilT_5_C"',
  '"TS","RN","Deg C","%","Deg C","Deg C","Deg C","Deg C","Deg C"',
  '"","","Smp","Smp","Smp","Smp","Smp","Smp","Smp"',
].join("\r\n");
const ROWS = [
  '"2026-12-16 10:00:00",100,-21.5,80.1,-3.2,-1.1,-0.4,-0.2,-110',
  '"2026-12-16 10:15:00",101,-21.7,"NAN",-3.3,-1.1,-0.4,-0.2,-110',
  '"2026-12-16 10:15:00",101,-21.8,79.0,-3.3,-1.1,-0.4,-0.2,-110',
  '"2026-12-16 10:30:00",102,-99,0,-3.4,-1.2,-0.4,-0.2,-110',
].join("\r\n");

test("splitCsv removes quotes and keeps commas inside quotes", () => {
  assert.deepEqual(splitCsv('"a,b",1,"NAN"'), ["a,b", "1", "NAN"]);
});

test("header names are read", () => {
  const h = parseHeader(HEAD + "\r\n" + ROWS);
  assert.equal(h.names[2], "AirT_Primary_C");
  assert.equal(h.info[1], "DBNF22");
});

test("tail parsing drops the cut first line, duplicates and NAN", () => {
  const h = parseHeader(HEAD);
  const tail = "3,-1.1,-0.4\r\n" + ROWS + "\r\n";
  const rows = parseRecords(tail, h.names, true);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].TIMESTAMP, "2026-12-16 10:15:00");
  assert.equal(rows[1].AirT_Primary_C, -21.8); // last duplicate wins
  assert.equal(rows[0].RECORD, 100);
});

test("a full file parses from its start too", () => {
  const h = parseHeader(HEAD);
  const rows = parseRecords(HEAD + "\r\n" + ROWS, h.names, false);
  assert.equal(rows.length, 3);
});

test("QC blanks open channels, impossible air temperatures and RH = 0", () => {
  const h = parseHeader(HEAD);
  const rows = qc(parseRecords(ROWS, h.names, false));
  assert.equal(rows[0].SoilT_5_C, null); // -110 C = open channel
  assert.equal(rows[2].AirT_Primary_C, null); // -99 C
  assert.equal(rows[2].RH, null); // dead RH sensor
  assert.equal(rows[0].SoilT_1_C, -3.2);
});

test("directory listing keeps only this station's .dat files", () => {
  const html = '<a href="DBNF22_DBNF22_QtrHrly.dat">x</a><a href="DBNF23_x.dat">y</a><a href="?C=N;O=D">s</a><a href="DBNF22_DBNF22_HrlyDiag.dat">z</a>';
  assert.deepEqual(listingNames(html, "DBNF22"), ["DBNF22_DBNF22_HrlyDiag.dat", "DBNF22_DBNF22_QtrHrly.dat"]);
});
