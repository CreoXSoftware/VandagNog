# Org calendar & leave — spec

Agreed 2026-11-27. Phase 1 = holidays, closures and events; phase 2 = leave.
Phase 3 (later, not specced): calendar feed for Outlook/Google, deliverable
roll-up, leave in timesheets.

## 1. Layers

| Layer | Kinds | Scope | Blocks scheduling? |
|---|---|---|---|
| Public holidays | `holiday` | Org (South Africa list) | Yes, in every project that follows org holidays |
| Closures | `closure` | Org or one project | Yes (org closures always; project closures in that project) |
| Events | `event` | Org or one project | No, information only |
| Person unavailable | `unavailable` | One person in one project | No, warns |
| Leave (phase 2) | `leave_requests` | One person, org-wide | No, warns |

**People never move task dates.** Leave and unavailability show as warnings on
Workload, Gantt bars, the task drawer and the approval panel.

**Adding or removing a holiday or closure does not move tasks either** (same as
today's project non-working days). Tasks already on that day stay where they are
until they are next edited or the project is rescheduled; the calendar shows
"N tasks in M projects fall on this day" with a *Reschedule those projects*
button (calls `reschedule_project`).

## 2. Holidays & closures (phase 1)

- One org holiday list (South Africa). `region` is not modelled yet; add a
  holiday-set table if a second country is ever needed.
- Owners/admins: the **SA public holidays** switch on the Calendar page
  (`organizations.sa_public_holidays`, changed 2026-12-01 from a per-year
  *Add* dialog because people forget each year). On, `set_org_sa_holidays`
  fills in New Year's Day, Human Rights Day, Good Friday, Family Day, Freedom
  Day, Workers' Day, Youth Day, National Women's Day, Heritage Day, Day of
  Reconciliation, Christmas Day, Day of Goodwill, plus the next free day after
  any that fall on a Sunday, from 5 years back to 30 ahead (SQL
  `sa_public_holidays(year)`). One-day holidays already on those dates are
  adopted, not duplicated. The rows are ordinary calendar rows marked
  `auto_holiday`, so admins can still rename or delete one; switching off
  deletes the `auto_holiday` rows. Switching on again extends the window.
  One-off holidays (elections) are added by hand.
- Each project has **Follow org public holidays** (default on). Off = the
  project ignores org `holiday` rows (e.g. a team working in Oman). Org
  closures always apply — the company is shut.
- The weekly working days stay per project (`projects.working_days`).

### Who can do what

| | Org holiday / org closure / org event | Project closure / event / unavailable |
|---|---|---|
| See | Org members; guests see holidays and closures only (their project schedules depend on them) | Project viewers |
| Create, edit, delete | Org owners/admins | Project editors |

### Migration of today's `non_working_days`

All six rows are in CreoX. The "xx" test row (Toets1) and Perdeby's "Public
holiday" (16 June, replaced by org holidays) are deleted. The rest become
project `closure` rows (blank reason → "Non-working day"), except **"Oman Trip 1: SRS and SDP"** (TAMBORA - OMAN FCS,
8–12 Nov 2026) which becomes a project `event` and stops blocking. The old
table is emptied, kept until the new frontend is live, then dropped by
`sql/non_working_days_drop.sql`.

## 3. Leave (phase 2)

### Request

- Type: annual, sick, family responsibility, unpaid, other.
- Start and end date; half day on the first and/or last day; note.
- Day count = org working days (Mon–Fri, `organizations.working_days`) in the
  range, minus org holidays and org closures, minus ½ for each half day. The
  count is stored on the request, and **recounted** (trigger on
  `calendar_events`, and when working days change) for pending/approved leave
  whenever an org holiday or closure over its dates is added, moved or
  removed; leave left with 0 days is cancelled. A person cannot have two overlapping pending/approved requests.
- Backdated requests are allowed.

### Statuses

`pending → approved | declined`, `pending | approved → cancelled`.

- **Sick leave is recorded, not requested:** it is approved on creation and the
  approver is notified.
- Requester can cancel their own pending or approved leave (approver notified).
- Approved leave cannot be edited; cancel and request again.
- Approver or owners/admins can cancel any approved leave (requester notified).

### Approver

- Org setting **Leave approver** (one person, must be owner/admin). CreoX: Danie
  Fourie.
- Only the approver gets the bell notification. All other owners/admins can
  approve, decline or cancel as backup.
- No approver set, or the approver is the requester → all owners/admins are
  notified. A sole owner's own leave is approved automatically.
- Approval panel shows conflicts: the requester's tasks in the period, per
  project.

### Balances

- Leave year = calendar year.
- Owners/admins set an allowance per person, per year, per type
  (`leave_allowances`). Blank = not tracked (days taken are still counted).
  A year without its own allowance uses the person's latest earlier one, so
  it is only set again when it changes.
- The approver or an owner/admin can **record** leave for someone (e.g. sick
  leave phoned in): approved at once, and the person is notified.
- **Annual leave carries over automatically:** all unused days (allowance +
  carried − approved taken) roll into the next year, with no cap or expiry.
  A negative balance carries over too. Other types do not carry over.
- Available = allowance + carried − approved − pending. Shown on the request
  form and to the approver.
- Exceeding the balance is allowed; the request shows a red warning.
- Balances are visible to the person, the approver and owners/admins only.

### Leave report (Reports page)

- A **Leave** report beside the time reports on the Reports page, exported
  with the existing CSV / Excel / PDF exporters.
- Period: a date range, a calendar year, or a **financial year**. The financial
  year's first month is an org setting (default March; CreoX's FY is
1 Mar – end Feb).
- People: one person or everyone. Owners/admins and the approver can choose
  anyone; a member only gets their own report.
- Contents per person:
  - every leave request overlapping the period: type, dates, days counted
    within the period, status, approver;
  - days taken per type within the period;
  - annual-leave balance for each leave (calendar) year the period touches:
    allowance, carried in, taken, pending, available. A financial year spans
    two leave years, so it shows two balance rows.
- Declined and cancelled requests are left out by default (toggle to include).

### Visibility

- Members see who is out and when ("Jan — on leave"), never the type or note.
- The person, the approver and owners/admins see everything.
- Guests see nothing of leave.
- Project calendar shows leave of that project's members only.

### Notifications

New bell events: `leave_requested` (to approver), `leave_decided` (to
requester), `leave_cancelled` (to the other side). Clicking opens the Calendar
on that request (switching to its organization). The payload carries the
person's and actor's names and the org id, since recipients often cannot read
each other's profiles.

## 4. Screens

- **Calendar** (new sidebar item, after Projects): month view with layer toggles
  (holidays, closures, events, leave, my projects' events); Team view (people ×
  days); list of upcoming items. Buttons: *Request leave* (members);
  *Add holiday / closure / event* and the *SA public holidays* switch (owners/admins);
  *Approvals* panel with a count badge (approver, owners/admins).
- **Project → Calendar tab**: same 3-month grid. Org holidays/closures shown
  read-only (link to Calendar); project closures and events editable by
  editors; leave and unavailability of project members (phase 2). The project
  settings get the *Follow org public holidays* switch.
- **Reports** becomes its own sidebar item (`/reports`) with tabs **Time** (the
  current tracker reports, templates included) and **Leave**. `/tracker/reports`
  redirects there; the tracker keeps a *Reports* link to the Time tab.
- **Org page**: Leave approver setting; leave allowances table (people × types
  for a year).
- Leave stays out of the time tracker and its reports.

## 5. Data model

Phase 1 (`sql/calendar_events.sql`):

- `calendar_events (id, org_id, project_id null, user_id null, kind, title,
  notes, start_date, end_date, created_by, created_at, updated_at)`.
  `org_id` is copied from the project for project rows.
- `projects.follow_org_holidays boolean default true`.
- `project_blocking_ranges(project_ids uuid[])`: the blocking ranges of each
  project — its own closures, org closures, org holidays if followed. **Both
  the client (`useNonWorkingDays`, Tasks, Workload) and the server
  (`non_working_dates` → snapping and rescheduling) read this one function**, so
  they cannot drift.

Phase 2 (`sql/leave.sql`): `leave_requests`, `leave_allowances`,
`organizations.leave_approver_id`, `organizations.working_days`,
`organizations.financial_year_start_month` (default 3). Both tables are
select-only for clients; every write goes through an RPC:
`request_leave`, `decide_leave`, `cancel_leave`, `set_leave_allowance`,
`set_org_leave_settings`. Reads: `org_leave_settings(org)`,
`org_whos_out(org, from, to)`, `leave_balances(org, year, user null)`,
`leave_days(org, from, to, half_start, half_end)`. The Leave report is built
in the browser from `leave_requests` + `leave_balances`
(`src/lib/leaveReport.ts` mirrors `leave_days` for days inside a period), so
there is no `leave_report` RPC.
