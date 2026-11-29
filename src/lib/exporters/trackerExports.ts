// Tracker report exporters: CSV, Excel, PDF.
// All inputs are already access-checked upstream (RLS + filter pipeline).
//
// Each renders the report lines the Reports page shows (lib/reportLayout
// buildReport), in its visible columns and order: group headers, summed lines,
// subtotals and the grand total come out exactly as on screen.

import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatHM, formatHoursDecimal } from '@/lib/timeFormat';
import { downloadBlob } from '@/lib/download';
import { NUMERIC_COLUMNS, type ColumnId, type ReportLine } from '@/lib/reportLayout';

export interface ReportExport {
  title: string;
  columns: { id: ColumnId; label: string }[];
  lines: ReportLine[];
  totalMs: number;
  range: { since: string; until: string };
  filters: string[];
  /** Meta sheet / PDF heading labels. */
  labels: { range: string; totalHours: string; totalDuration: string; filters: string };
}

// Task tree depth as leading spaces: the only indent CSV and Excel cells keep.
const INDENT = '    ';

function cell(line: ReportLine, col: ColumnId, indent: boolean): string | number {
  if (col === 'hours') return line.ms == null ? '' : Number(formatHoursDecimal(line.ms));
  if (col === 'duration') return line.ms == null ? '' : formatHM(line.ms);
  const text = line.text[col] ?? '';
  const depth = line.indent[col] ?? 0;
  return indent && text && depth ? INDENT.repeat(depth) + text : text;
}

function body(s: ReportExport, indent: boolean): (string | number)[][] {
  return s.lines.map((l) => s.columns.map((c) => cell(l, c.id, indent)));
}

function fileBase(s: ReportExport): string {
  return `time-report_${s.range.since}_${s.range.until}`;
}

// CSV ------------------------------------------------------------------------

export function exportCSV(s: ReportExport): void {
  const lines = [s.columns.map((c) => csvField(c.label)).join(',')];
  for (const r of body(s, true)) lines.push(r.map(csvField).join(','));
  // The BOM makes Excel read UTF-8 (› and “” in task names).
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `${fileBase(s)}.csv`);
}

function csvField(v: string | number): string {
  const str = String(v ?? '');
  if (/[",\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

// Excel ----------------------------------------------------------------------

export function exportExcel(s: ReportExport): void {
  const wb = XLSX.utils.book_new();

  const data: (string | number)[][] = [s.columns.map((c) => c.label), ...body(s, true)];
  const ws = XLSX.utils.aoa_to_sheet(data);
  ws['!cols'] = s.columns.map((c) => ({ wch: columnWidth(c.id) }));
  // Outline levels, so Excel can fold each group (the +/- in the margin).
  // The header row and a group's own header / subtotal stay at its parent's level.
  ws['!rows'] = [{}, ...s.lines.map((l) => (l.ancestors.length ? { level: Math.min(l.ancestors.length, 7) } : {}))];
  XLSX.utils.book_append_sheet(wb, ws, 'Report');

  const meta: (string | number)[][] = [
    [s.title],
    [s.labels.range, `${s.range.since} → ${s.range.until}`],
    [s.labels.totalHours, Number(formatHoursDecimal(s.totalMs))],
    [s.labels.totalDuration, formatHM(s.totalMs)],
    [],
    [s.labels.filters],
    ...s.filters.map((f) => ['', f]),
  ];
  const metaWs = XLSX.utils.aoa_to_sheet(meta);
  metaWs['!cols'] = [{ wch: 16 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, metaWs, 'Meta');

  XLSX.writeFile(wb, `${fileBase(s)}.xlsx`);
}

function columnWidth(col: ColumnId): number {
  switch (col) {
    case 'task': return 40;
    case 'notes': return 40;
    case 'project': return 24;
    case 'client':
    case 'user': return 20;
    case 'date':
    case 'week': return 12;
    case 'month': return 9;
    case 'start':
    case 'end':
    case 'hours': return 8;
    case 'duration': return 10;
    default: return 22; // Task L1…
  }
}

// PDF ------------------------------------------------------------------------

export function exportPDF(s: ReportExport): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });

  doc.setFontSize(14);
  doc.text(s.title, 40, 40);
  doc.setFontSize(10);
  doc.setTextColor(100);
  doc.text(`${s.labels.range}: ${s.range.since} → ${s.range.until}`, 40, 58);
  doc.text(`${s.labels.totalDuration}: ${formatHM(s.totalMs)} (${formatHoursDecimal(s.totalMs)} h)`, 40, 72);
  if (s.filters.length) {
    doc.text(`${s.labels.filters}: ${s.filters.join('  ·  ')}`, 40, 86);
  }
  doc.setTextColor(0);

  const numericIdx = new Set(s.columns.flatMap((c, i) => (NUMERIC_COLUMNS.has(c.id) ? [i] : [])));
  autoTable(doc, {
    startY: 100,
    head: [s.columns.map((c) => c.label)],
    body: body(s, false).map((r) => r.map(String)),
    styles: { fontSize: 8, cellPadding: 4 },
    headStyles: { fillColor: [240, 240, 240], textColor: 30, fontStyle: 'bold' },
    columnStyles: Object.fromEntries([...numericIdx].map((i) => [i, { halign: 'right' as const, cellWidth: 50 }])),
    didParseCell: (data) => {
      if (data.section !== 'body') return;
      const line = s.lines[data.row.index];
      if (!line) return;
      if (line.kind !== 'detail') data.cell.styles.fontStyle = 'bold';
      if (line.kind === 'subtotal' || line.kind === 'grand') data.cell.styles.fillColor = [246, 246, 246];
      const depth = line.indent[s.columns[data.column.index]?.id] ?? 0;
      if (depth) data.cell.styles.cellPadding = { top: 4, bottom: 4, right: 4, left: 4 + depth * 10 };
    },
  });

  doc.save(`${fileBase(s)}.pdf`);
}
