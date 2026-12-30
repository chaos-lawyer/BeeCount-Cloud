import { crc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { reimbursementXlsx } from './reimbursementXlsx'

const item = { date: '2024-02-29', amountMinor: 1351, project: '项目甲', reason: '车费', invoice: '电子' }
const sheet = 'xl/worksheets/sheet1.xml'

// Follow the ZIP directory instead of reading XML by scanning the whole file.
async function readPackage(blob: Blob) {
  const buffer = await blob.arrayBuffer()
  const view = new DataView(buffer)
  const u16 = (offset: number) => view.getUint16(offset, true)
  const u32 = (offset: number) => view.getUint32(offset, true)
  const text = new TextDecoder('utf-8', { fatal: true })
  const end = buffer.byteLength - 22
  expect(u32(end)).toBe(0x06054b50)
  let offset = u32(end + 16)
  expect(offset + u32(end + 12)).toBe(end)
  const parts: Record<string, string> = {}
  for (let i = 0; i < u16(end + 10); i++) {
    expect(u32(offset)).toBe(0x02014b50)
    expect(u16(offset + 10)).toBe(0)
    const length = u16(offset + 28)
    const path = text.decode(new Uint8Array(buffer, offset + 46, length))
    const local = u32(offset + 42)
    expect(u32(local)).toBe(0x04034b50)
    expect(text.decode(new Uint8Array(buffer, local + 30, u16(local + 26)))).toBe(path)
    const start = local + 30 + u16(local + 26) + u16(local + 28)
    const body = new Uint8Array(buffer, start, u32(offset + 24))
    expect(u32(offset + 16)).toBe(crc32(body))
    expect(u32(local + 14)).toBe(u32(offset + 16))
    parts[path] = text.decode(body)
    offset += 46 + length + u16(offset + 30) + u16(offset + 32)
  }
  expect(offset).toBe(end)
  return parts
}

describe('reimbursementXlsx', () => {
  it('produces one five-column sheet with numeric dates and exact decimal amounts in input order', async () => {
    const blob = reimbursementXlsx([item, { ...item, date: '1970-01-01', amountMinor: 1 }])
    expect(blob.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    const parts = await readPackage(blob)
    expect(parts['[Content_Types].xml']).toContain('spreadsheetml.sheet.main+xml')
    expect(parts['_rels/.rels']).toContain('Target="xl/workbook.xml"')
    expect(parts['xl/_rels/workbook.xml.rels']).toContain('Target="worksheets/sheet1.xml"')
    expect(parts['xl/workbook.xml'].match(/<sheet /g)).toHaveLength(1)
    expect(parts['xl/workbook.xml']).toContain('name="每月报销表"')
    expect(parts['xl/styles.xml']).toContain('numFmtId="14"')
    const xml = parts[sheet]
    expect(xml.match(/<row /g)).toHaveLength(3)
    expect(xml.match(/<c /g)).toHaveLength(15)
    expect(Array.from(xml.matchAll(/<t [^>]+>(.*?)<\/t>/g), m => m[1])).toEqual([
      '发生日期', '报销金额', '项目', '事项', '发票', '项目甲', '车费', '电子', '项目甲', '车费', '电子',
    ])
    expect(xml).toContain('<c r="A2" s="1"><v>45351</v></c><c r="B2"><v>13.51</v></c>')
    expect(xml).toContain('<c r="A3" s="1"><v>25569</v></c><c r="B3"><v>0.01</v></c>')
  })

  it('keeps formula prefixes, newlines, XML metacharacters and emoji as safe, literal text', async () => {
    const parts = await readPackage(reimbursementXlsx([
      { ...item, project: '=1+1', invoice: '+001', reason: '-10' },
      { ...item, project: '@SUM(A1)', invoice: '', reason: ' 🐝\t甲&乙\r\n</t><f>"值"\u0000\u000b\ud800\ufffe ' },
    ]))
    const xml = parts[sheet]
    for (const value of ['=1+1', '+001', '-10', '@SUM(A1)', '', ' 🐝\t甲&amp;乙\n&lt;/t&gt;&lt;f&gt;"值" ']) {
      expect(xml).toContain(`<is><t xml:space="preserve">${value}</t></is>`)
    }
    expect(xml.match(/t="inlineStr"/g)).toHaveLength(11)
    expect(xml).not.toContain('<f>')
  })

  it('supports an empty list and Excel’s 1900 date boundary', async () => {
    const empty = await readPackage(reimbursementXlsx([]))
    expect(empty[sheet]).toContain('ref="A1:E1"')
    expect(empty[sheet].match(/<row /g)).toHaveLength(1)
    const dates = ['1900-01-01', '1900-02-28', '1900-03-01']
    const parts = await readPackage(reimbursementXlsx(dates.map(date => ({ ...item, date }))))
    expect(Array.from(parts[sheet].matchAll(/s="1"><v>(\d+)<\/v>/g), m => m[1])).toEqual(['1', '59', '61'])
  })

  it('rejects malformed dates and non-positive or unsafe amounts', () => {
    for (const date of ['2026-02-29', '2026-13-01', '1899-12-31', '2026-01-01T00:00:00Z']) {
      expect(() => reimbursementXlsx([{ ...item, date }])).toThrow(RangeError)
    }
    for (const amountMinor of [0, -1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => reimbursementXlsx([{ ...item, amountMinor }])).toThrow(RangeError)
    }
  })
})
