type ReimbursementRow = {
  date: string
  amountMinor: number
  project: string
  reason: string
  invoice: string
}

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships'

function excelDate(date: string) {
  // Read the calendar date as UTC midnight to avoid timezone and DST shifts.
  const day = new Date(date + 'T00:00:00Z')
  if (!Number.isFinite(day.getTime()) || date < '1900-01-01' || day.toISOString().slice(0, 10) !== date) {
    throw new RangeError('Invalid reimbursement date')
  }
  // Excel reserves serial 60 for the fictitious 1900-02-29.
  return (day.getTime() - Date.UTC(1899, 11, 31)) / 86400000 + (date >= '1900-03-01' ? 1 : 0)
}

export function decimal(minor: number) {
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new RangeError('Invalid reimbursement amount')
  const digits = String(minor).padStart(3, '0')
  return digits.slice(0, -2) + '.' + digits.slice(-2)
}

function textCell(ref: string, value: string) {
  // Inline strings keep formula-like prefixes literal without adding apostrophes.
  const escaped = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\ud800-\udfff\ufffe\uffff]/gu, '')
    .replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<c r="${ref}" t="inlineStr" s="2"><is><t xml:space="preserve">${escaped}</t></is></c>`
}

function worksheet(rows: readonly ReimbursementRow[]) {
  const headers = ['发生日期', '报销金额', '项目', '事项', '发票']
  const columns = [16, 16, 24, 52, 24].map((width, i) =>
    `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('')
  const header = headers.map((name, i) => textCell('ABCDE'[i] + '1', name)).join('')
  const body = rows.map((row, index) => {
    const n = index + 2
    return `<row r="${n}"><c r="A${n}" s="1"><v>${excelDate(row.date)}</v></c>`
      + `<c r="B${n}"><v>${decimal(row.amountMinor)}</v></c>`
      + textCell('C' + n, row.project) + textCell('D' + n, row.reason) + textCell('E' + n, row.invoice)
      + '</row>'
  }).join('')
  return `<worksheet xmlns="${main}"><dimension ref="A1:E${rows.length + 1}"/><cols>${columns}</cols>
    <sheetData><row r="1">${header}</row>${body}</sheetData></worksheet>`
}

export function reimbursementXlsx(rows: readonly ReimbursementRow[]): Blob {
  return zipXml({
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${packageRel}">
      <Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${rel}">
      <sheets><sheet name="每月报销表" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRel}">
      <Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/>
    </Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${main}">
      <fonts count="1"><font/></fonts>
      <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
      <borders count="1"><border/></borders>
      <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
      <cellXfs count="3">
        <xf numFmtId="0" xfId="0"/>
        <xf numFmtId="14" xfId="0" applyNumberFormat="1"/>
        <xf numFmtId="0" xfId="0" applyAlignment="1"><alignment wrapText="1"/></xf>
      </cellXfs>
      <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    </styleSheet>`,
    'xl/worksheets/sheet1.xml': worksheet(rows),
  })
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0)
  return n
})

// A ZIP32 archive of fixed ASCII paths and UTF-8 XML parts, using the STORE method.
function zipXml(files: Record<string, string>): Blob {
  const encoder = new TextEncoder()
  const body: BlobPart[] = []
  const directory: BlobPart[] = []
  let offset = 0
  let directorySize = 0
  const entries = Object.entries(files)
  for (const [path, xml] of entries) {
    const name = encoder.encode(path)
    const bytes = encoder.encode(xml)
    let crc = 0xffffffff
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]

    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(12, 0x21, true) // DOS date 1980-01-01
    local.setUint32(14, ~crc, true)
    local.setUint32(18, bytes.length, true)
    local.setUint32(22, bytes.length, true)
    local.setUint16(26, name.length, true)
    body.push(local, name, bytes)

    const central = new DataView(new ArrayBuffer(46))
    central.setUint32(0, 0x02014b50, true)
    central.setUint16(4, 20, true)
    new Uint8Array(central.buffer).set(new Uint8Array(local.buffer, 4), 6)
    central.setUint32(42, offset, true)
    directory.push(central, name)
    directorySize += central.byteLength + name.length
    offset += local.byteLength + name.length + bytes.length
  }

  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, directorySize, true)
  end.setUint32(16, offset, true)
  return new Blob([...body, ...directory, end], { type: mime })
}
