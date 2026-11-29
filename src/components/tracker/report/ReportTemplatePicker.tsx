import { RotateCcw, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { useT } from '@/lib/i18n';
import { useCurrentOrg } from '@/lib/currentOrg';
import { useAuth } from '@/hooks/useAuth';
import {
  TemplatesSetupMissingError,
  useDeleteReportTemplate,
  useReportTemplates,
  useSaveReportTemplate,
} from '@/hooks/useReportTemplates';
import type { ReportLayout } from '@/lib/reportLayout';
import type { ReportTemplate } from '@/types/db';

const UNIQUE_VIOLATION = '23505';

// Load, save, save as and delete the organization's report templates. The
// creator of a template and the org's owners/admins may overwrite or delete
// it; everyone else saves a copy.
export function ReportTemplatePicker({
  layout,
  activeId,
  modified,
  onLoad,
  onSaved,
  onReset,
}: {
  layout: ReportLayout;
  activeId: string | null;
  /** The layout differs from the active template's. */
  modified: boolean;
  onLoad: (tpl: ReportTemplate) => void;
  onSaved: (tpl: ReportTemplate) => void;
  onReset: () => void;
}) {
  const t = useT();
  const { org } = useCurrentOrg();
  const { user } = useAuth();
  const { data: templates = [], error } = useReportTemplates();
  const save = useSaveReportTemplate();
  const del = useDeleteReportTemplate();

  const active = templates.find((x) => x.id === activeId) ?? null;
  const isAdmin = org.my_role === 'owner' || org.my_role === 'admin';
  const canEdit = !!active && (active.created_by === user?.id || isAdmin);
  const guest = org.my_role === 'guest';
  const setupMissing = error instanceof TemplatesSetupMissingError;

  const fail = (e: unknown) => {
    const code = (e as { code?: string }).code;
    toast.error(
      code === UNIQUE_VIOLATION
        ? t('tracker.report.duplicateName')
        : e instanceof TemplatesSetupMissingError
          ? t('tracker.report.setupMissing')
          : (e as Error).message,
    );
  };

  function saveAs() {
    const name = window.prompt(t('tracker.report.saveAsPrompt'), active ? `${active.name} (2)` : '')?.trim();
    if (!name) return;
    save.mutate(
      { name, layout },
      {
        onSuccess: (tpl) => {
          onSaved(tpl);
          toast.success(t('tracker.report.saved'));
        },
        onError: fail,
      },
    );
  }

  function overwrite() {
    if (!active) return;
    save.mutate(
      { id: active.id, layout },
      {
        onSuccess: (tpl) => {
          onSaved(tpl);
          toast.success(t('tracker.report.saved'));
        },
        onError: fail,
      },
    );
  }

  function remove() {
    if (!active || !window.confirm(t('tracker.report.deleteConfirm', { name: active.name }))) return;
    del.mutate(active.id, {
      onSuccess: () => {
        onReset();
        toast.success(t('tracker.report.deleted'));
      },
      onError: fail,
    });
  }

  const reset = (
    <Button size="sm" variant="ghost" onClick={onReset} title={t('tracker.report.resetLayoutHint')}>
      <RotateCcw size={12} /> {t('tracker.report.resetLayout')}
    </Button>
  );

  // Templates are for the organization's members; guests can only reset.
  if (guest) return <div className="flex items-center gap-2 text-xs">{reset}</div>;

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-neutral-500 dark:text-neutral-400">{t('tracker.report.template')}</span>
      <Select
        className="h-7 text-xs max-w-[16rem]"
        value={active?.id ?? ''}
        disabled={setupMissing}
        onChange={(e) => {
          const tpl = templates.find((x) => x.id === e.target.value);
          if (tpl) onLoad(tpl);
          else onReset();
        }}
      >
        <option value="">{t('tracker.report.unsaved')}</option>
        {templates.map((x) => (
          <option key={x.id} value={x.id}>{x.name}</option>
        ))}
      </Select>
      {active && modified && (
        <span className="text-amber-600 dark:text-amber-400">{t('tracker.report.modified')}</span>
      )}
      {active && canEdit && (
        <Button size="sm" variant="outline" onClick={overwrite} disabled={!modified || save.isPending}>
          <Save size={12} /> {t('tracker.report.save')}
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        onClick={saveAs}
        disabled={setupMissing || save.isPending}
        title={active && !canEdit ? t('tracker.report.notYours') : undefined}
      >
        <Save size={12} /> {t('tracker.report.saveAs')}
      </Button>
      {active && canEdit && (
        <Button size="sm" variant="ghost" onClick={remove} disabled={del.isPending} title={t('tracker.report.delete')}>
          <Trash2 size={12} />
        </Button>
      )}
      {reset}
      {setupMissing && <span className="text-red-600 dark:text-red-400">{t('tracker.report.setupMissing')}</span>}
    </div>
  );
}
