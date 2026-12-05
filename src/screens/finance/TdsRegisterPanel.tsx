import { useMemo, useState } from 'react';
import { formatCurrency } from '@/lib/currencyUtils';
import { getLocalDateString } from '@/lib/dateUtils';
import { getJobAgentTdsAmount } from '@/lib/jobUtils';
import {
  buildTdsRegisterCsv,
  listRecentTdsQuarters,
  TDS_WARNING_LABELS,
} from '@/lib/tdsRegisterUtils';
import { useAgentProfileMutations, useAgentProfilesQuery } from '@/hooks/useAgentProfilesQuery';
import { useTdsRegisterQuery } from '@/hooks/useTdsRegisterQuery';
import { useToast } from '@/hooks/useToast';
import type { AgentProfile, Job } from '@/types';

interface TdsRegisterPanelProps {
  jobs: Job[];
}

const agentKey = (name: string) => name.trim().toLowerCase();

interface AgentRowProps {
  name: string;
  profile: AgentProfile | undefined;
}

function AgentRow({ name, profile }: AgentRowProps) {
  const { save } = useAgentProfileMutations();
  const toast = useToast();
  const [pan, setPan] = useState(profile?.pan ?? '');
  const [section, setSection] = useState(profile?.tdsSection ?? '');

  const dirty = (profile?.pan ?? '') !== pan.trim() || (profile?.tdsSection ?? '') !== section.trim();

  const handleSave = () => {
    save.mutate(
      {
        id: profile?.id,
        name: profile?.name ?? name,
        pan: pan.trim() ? pan.trim().toUpperCase() : null,
        tdsSection: section.trim() ? section.trim().toUpperCase() : null,
      },
      {
        onSuccess: () => toast.success('Saved', `${name} updated`),
        onError: (error) =>
          toast.error('Error', error instanceof Error ? error.message : 'Could not save the agent'),
      }
    );
  };

  return (
    <tr>
      <td className="fw-600">{name}</td>
      <td>
        <input
          className="tds-cell-input"
          aria-label={`PAN for ${name}`}
          value={pan}
          maxLength={10}
          placeholder="ABCDE1234F"
          onChange={(e) => setPan(e.target.value.toUpperCase())}
        />
      </td>
      <td>
        <input
          className="tds-cell-input tds-cell-input--short"
          aria-label={`TDS section for ${name}`}
          value={section}
          maxLength={8}
          placeholder="194C"
          onChange={(e) => setSection(e.target.value.toUpperCase())}
        />
      </td>
      <td className="color-muted">{profile?.deducteeType ?? '—'}</td>
      <td className="text-right">
        <button
          type="button"
          className="fin-export-btn"
          onClick={handleSave}
          disabled={!dirty || save.isPending}
        >
          {save.isPending ? 'Saving…' : 'Save'}
        </button>
      </td>
    </tr>
  );
}

/**
 * Per-quarter register of TDS deducted from agents, with each agent's PAN and section.
 *
 * Shaped as plain facts (deductee, amounts, challans) rather than any one government form: the
 * return is Form 26Q up to FY 2025-26 and Form 140 after, and the CA's software wants the same
 * data for either. SLW does not file anything.
 */
export function TdsRegisterPanel({ jobs }: TdsRegisterPanelProps) {
  const today = getLocalDateString(new Date());
  const quarters = useMemo(() => listRecentTdsQuarters(today, 8), [today]);
  const [quarterKey, setQuarterKey] = useState(quarters[0].key);
  const quarter = quarters.find((q) => q.key === quarterKey) ?? quarters[0];

  const { data: register, isLoading, isError } = useTdsRegisterQuery(quarter.from, quarter.to);
  const { data: profiles = [] } = useAgentProfilesQuery();

  const agentNames = useMemo(() => {
    const byKey = new Map<string, string>();
    profiles.forEach((profile) => byKey.set(agentKey(profile.name), profile.name));
    jobs.forEach((job) => {
      const name = (job.agentName ?? '').trim();
      if (name && getJobAgentTdsAmount(job) > 0 && !byKey.has(agentKey(name))) {
        byKey.set(agentKey(name), name);
      }
    });
    return [...byKey.values()].sort((a, b) => a.localeCompare(b));
  }, [jobs, profiles]);

  const profileByKey = useMemo(
    () => new Map(profiles.map((profile) => [agentKey(profile.name), profile])),
    [profiles]
  );

  // This shop has never deducted TDS from an agent: nothing to register.
  if (agentNames.length === 0) return null;

  const handleExport = () => {
    if (!register) return;
    const blob = new Blob([buildTdsRegisterCsv(register)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `slw-tds-register-${quarter.key}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const pastDue = today > quarter.dueDate;

  return (
    <div className="fin-table-tile">
      <div className="tds-head">
        <div className="fin-chart-title">TDS register for the return</div>
        <div className="tds-head-actions">
          <select
            className="tds-cell-input"
            aria-label="Return period"
            value={quarter.key}
            onChange={(e) => setQuarterKey(e.target.value)}
          >
            {quarters.map((q) => (
              <option key={q.key} value={q.key}>
                {q.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="fin-export-btn"
            onClick={handleExport}
            disabled={!register || register.rows.length === 0}
          >
            Export CSV
          </button>
        </div>
      </div>

      <p className="tds-note">
        This quarter is reported on <strong>{quarter.formName}</strong>
        {quarter.formName === 'Form 140' ? ' (it replaced Form 26Q from 1 April 2026)' : ''}, due by{' '}
        <strong>{quarter.dueDate}</strong>
        {pastDue ? ' — that date has passed.' : '.'} SLW prepares the figures only; your CA files the
        return, and should confirm each agent&apos;s PAN and section.
      </p>

      {isLoading && <p className="fin-empty">Loading…</p>}
      {isError && <p className="tds-warn">Could not load the register.</p>}

      {register && (
        <>
          <div className="fin-stats fin-stats-3">
            <div className="fin-stat">
              <span className="fin-stat-label">Deducted</span>
              <span className="fin-stat-value">{formatCurrency(register.summary.totalTds)}</span>
              <span className="fin-stat-sub">
                {register.summary.rowCount} deduction{register.summary.rowCount === 1 ? '' : 's'}
              </span>
            </div>
            <div className="fin-stat fin-stat--green">
              <span className="fin-stat-label">Deposited</span>
              <span className="fin-stat-value">{formatCurrency(register.summary.totalDeposited)}</span>
              <span className="fin-stat-sub">Challans covering this period</span>
            </div>
            <div className={`fin-stat${register.summary.undeposited > 0.009 ? ' fin-stat--red' : ' fin-stat--green'}`}>
              <span className="fin-stat-label">Not yet deposited</span>
              <span className="fin-stat-value">{formatCurrency(register.summary.undeposited)}</span>
              <span className="fin-stat-sub">For this period</span>
            </div>
          </div>

          {(register.summary.rowsMissingPan > 0 || register.summary.rowsMissingSection > 0) && (
            <p className="tds-warn">
              {register.summary.rowsMissingPan} deduction
              {register.summary.rowsMissingPan === 1 ? ' has' : 's have'} no PAN and{' '}
              {register.summary.rowsMissingSection} no section. Without a PAN, tax must be deducted at
              the higher rate (20% or the section rate, section 206AA). Fill them in below.
            </p>
          )}

          {register.rows.length > 0 && (
            <div className="fin-table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Agent</th>
                    <th>PAN</th>
                    <th>Section</th>
                    <th className="text-right">Credited</th>
                    <th className="text-right">TDS</th>
                    <th className="text-right">Rate</th>
                    <th>Check</th>
                  </tr>
                </thead>
                <tbody>
                  {register.rows.map((row) => (
                    <tr key={row.jobId}>
                      <td>{row.date}</td>
                      <td className="fw-600">{row.agentName}</td>
                      <td className="color-muted">{row.pan ?? '—'}</td>
                      <td className="color-muted">{row.tdsSection ?? '—'}</td>
                      <td className="text-right">{formatCurrency(row.amountCredited)}</td>
                      <td className="text-right">{formatCurrency(row.tdsDeducted)}</td>
                      <td className="text-right color-muted">{row.ratePercent}%</td>
                      <td className={row.warnings.length > 0 ? 'color-red' : 'color-muted'}>
                        {row.warnings.length > 0
                          ? row.warnings.map((warning) => TDS_WARNING_LABELS[warning]).join(', ')
                          : 'OK'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {register.rows.length === 0 && (
            <p className="fin-empty">No TDS was deducted from agents in this period.</p>
          )}
        </>
      )}

      <div className="tds-head tds-agents-head">
        <div className="fin-chart-title">Agents</div>
      </div>
      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>PAN</th>
              <th>Section</th>
              <th>Type</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {agentNames.map((name) => {
              const profile = profileByKey.get(agentKey(name));
              // Remount when the saved values change so the inputs follow the server.
              const rowKey = `${name}:${profile?.id ?? 'new'}:${profile?.pan ?? ''}:${profile?.tdsSection ?? ''}`;
              return <AgentRow key={rowKey} name={name} profile={profile} />;
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
