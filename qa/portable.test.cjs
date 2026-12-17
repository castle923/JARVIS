'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { extract } = require('../desktop/portable.cjs');

const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const officeNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (~crc) >>> 0;
}

function zip(entries) {
  const payload = [], directory = [];
  let offset = 0;
  for (const [name, xml] of Object.entries(entries)) {
    const filename = Buffer.from(name), data = Buffer.from(xml), crc = crc32(data);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20,4); local.writeUInt32LE(crc,14);
    local.writeUInt32LE(data.length,18); local.writeUInt32LE(data.length,22); local.writeUInt16LE(filename.length,26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20,4); central.writeUInt16LE(20,6); central.writeUInt32LE(crc,16);
    central.writeUInt32LE(data.length,20); central.writeUInt32LE(data.length,24); central.writeUInt16LE(filename.length,28); central.writeUInt32LE(offset,42);
    payload.push(local,filename,data); directory.push(central,filename);
    offset += local.length + filename.length + data.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22), count = Object.keys(entries).length;
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(count,8); end.writeUInt16LE(count,10);
  end.writeUInt32LE(central.length,12); end.writeUInt32LE(offset,16);
  return Buffer.concat([...payload,central,end]);
}

async function fixture(fn) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-portable-'));
  try { await fn(folder); }
  finally {
    for (const name of await fs.readdir(folder)) await fs.unlink(path.join(folder,name));
    await fs.rmdir(folder);
    await assert.rejects(fs.stat(folder), { code:'ENOENT' });
  }
}

test('reads synthetic XLSX cell values and rejects DTD XML', { skip:process.platform !== 'win32' }, async () => fixture(async (folder) => {
  const entries = {
    'xl/workbook.xml': `<workbook xmlns="${sheetNs}" xmlns:r="${officeNs}"><sheets><sheet name="Report" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${officeNs}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `<sst xmlns="${sheetNs}"><si><r><t>합성 </t></r><r><t>자료</t></r></si></sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${sheetNs}"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>fixture</t></is></c><c r="C1"><f>1+1</f><v>2</v></c><c r="D1" t="b"><v>1</v></c></row></sheetData></worksheet>`,
  };
  const file = path.join(folder,'test.xlsx');
  await fs.writeFile(file,zip(entries));
  assert.equal(await extract(file),'[Report]\nA1=합성 자료 | B1=fixture | C1=2 | D1=TRUE');
  const malformed = path.join(folder,'doctype.xlsx');
  entries['xl/sharedStrings.xml'] = '<!DOCTYPE sst [<!ENTITY bad "synthetic forbidden">]>' + entries['xl/sharedStrings.xml'];
  await fs.writeFile(malformed,zip(entries));
  await assert.rejects(extract(malformed),/확인하지 못했습니다/);
  const aborted = AbortSignal.abort();
  await assert.rejects(extract(file,aborted),{name:'AbortError'});
}));

test('local OCR reads a Playwright-generated synthetic PDF', { skip:process.platform !== 'win32', timeout:55000 }, async () => fixture(async (folder) => {
  const { chromium } = require('playwright-core');
  const executablePath = path.join(process.env.ProgramFiles || 'C:\\Program Files','Google','Chrome','Application','chrome.exe');
  const browser = await chromium.launch({ executablePath, headless:true, args: [
    '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND',
  ] });
  const file = path.join(folder,'test.pdf');
  try {
    const context = await browser.newContext({ offline:true });
    const page = await context.newPage();
    await page.setContent('<main style="font: bold 48pt Arial; margin: 25mm">SYNTHETIC REPORT<br>LOCAL TEST PAGE</main>');
    await page.pdf({ path:file, format:'A4' });
  } finally { await browser.close(); }
  const text = await extract(file);
  assert.match(text,/SYNTHETIC\s+REPORT/i);
  assert.match(text,/LOCAL\s+TEST\s+PAGE/i);
}));
