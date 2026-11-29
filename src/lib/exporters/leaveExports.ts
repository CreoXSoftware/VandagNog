// Leave report exporters: CSV, Excel, PDF. The report is a few plain tables
// (requests, days per type, annual-leave balances), each exported as shown.

import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { downloadBlob } from '@/lib/download';

export type Cell = string | number;

export interface LeaveExportSection {
  title: string;
  columns: string[];
  rows: Cell[][];
  /** Column indexes to right-align (numbers). */
  numeric: number[];
}

export interface LeaveExport {
  title: string;
  /** Lines under the title: period, person, filters. */
  meta: string[];
  sections: LeaveExportSection[];
  fileBase: string;
}

function csvField(v: Cell): string {
  const str = String(v ?? '');
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function exportLeaveCSV(s: LeaveExport): void {
  const lines: string[] = [csvField(s.title), ...s.meta.map(csvField), ''];
  for (const sec of s.sections) {
    lines.push(csvField(sec.title));
    lines.push(sec.columns.map(csvField).join(','));
    for (const r of sec.rows) lines.push(r.map(csvField).join(','));
    lines.push('');
  }
  // The BOM makes Excel read UTF-8.
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `${s.fileBase}.csv`);
}

export function exportLeaveExcel(s: LeaveExport): void {
  const wb = XLSX.utils.book_new();
  for (const sec of s.sections) {
    const ws = XLSX.utils.aoa_to_sheet([sec.columns, ...sec.rows]);
    ws['!cols'] = sec.columns.map((c, i) => ({ wch: sec.numeric.includes(i) ? 10 : Math.max(14, c.length + 2) }));
    // Sheet names: max 31 chars, no []:*?/\
    XLSX.utils.book_append_sheet(wb, ws, sec.title.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31));
  }
  const meta = XLSX.utils.aoa_to_sheet([[s.title], ...s.meta.map((m) => [m])]);
  meta['!cols'] = [{ wch: 70 }];
  XLSX.utils.book_append_sheet(wb, meta, 'Meta');
  XLSX.writeFile(wb, `${s.fileBase}.xlsx`);
}

export function exportLeavePDF(s: LeaveExport): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  doc.setFontSize(14);
  doc.text(s.title, 40, 40);
  doc.setFontSize(10);
  doc.setTextColor(100);
  let y = 58;
  for (const m of s.meta) {
    doc.text(m, 40, y);
    y += 14;
  }
  doc.setTextColor(0);
  y += 6;

  for (const sec of s.sections) {
    doc.setFontSize(11);
    doc.text(sec.title, 40, y + 8);
    autoTable(doc, {
      startY: y + 14,
      head: [sec.columns],
      body: sec.rows.length ? sec.rows.map((r) => r.map(String)) : [[{ content: '—', colSpan: sec.columns.length }]],
      styles: { fontSize: 8, cellPadding: 4 },
      headStyles: { fillColor: [240, 240, 240], textColor: 30, fontStyle: 'bold' },
      columnStyles: Object.fromEntries(sec.numeric.map((i) => [i, { halign: 'right' as const }])),
      margin: { left: 40, right: 40 },
    });
    // jspdf-autotable records where the last table ended.
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 24;
    if (y > doc.internal.pageSize.getHeight() - 80) {
      doc.addPage();
      y = 40;
    }
  }
  doc.save(`${s.fileBase}.pdf`);
}
