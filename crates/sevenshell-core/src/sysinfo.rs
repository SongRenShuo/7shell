//! What a machine says about itself: services, disks, accounts, the network, the journal.
//!
//! The host monitor answers "how busy is this machine" with a sample taken every couple of seconds.
//! This is the slower, wider question behind the system panel: what is running, what is mounted,
//! who can log in, how the machine is addressed, and what the journal has said lately. It is read
//! once when the page opens rather than polled, because none of these facts changes between two
//! breaths and a page that refreshes a service list every two seconds is a page that makes a server
//! work to stay still.
//!
//! Three properties are not style, and changing any of them is a change to the security model
//! (`docs/security-model.md`, "Commands nobody typed are a constant, not a string"):
//!
//! 1. **Every command is a constant.** There is no value from a caller, a settings file or a
//!    response anywhere in the command text. The exceptions are the journal read's three narrowings,
//!    and each one is judged before it is formatted in: the line count arrives as an integer that is
//!    clamped and then formatted with `{lines}`; the unit name has to pass the same whitelist a
//!    service verb's target passes ([`is_unit_name`] — letters, digits and the `@ . : _ -` a real
//!    unit uses); and the level is one of four constants ([`JOURNAL_PRIORITIES`]) whose tool spelling
//!    this file formats in. So what reaches the shell is a number, a name and a word this file
//!    produced, never text somebody sent.
//! 2. **The commands are read-only.** No redirection that writes, nothing that starts, stops or
//!    changes a unit. The panel can be left open on a production host without the panel being the
//!    reason anything happened.
//! 3. **One round trip for the overview.** Eighteen cheap commands over one connection cost far
//!    less than eighteen waits, and the panel that opens with eighteen spinning rows reads as
//!    broken before it reads as thorough. The markers that split the output are the parse, exactly
//!    as in [`crate::monitor`].
//!
//! A section that could not be read is an empty list rather than a failed overview: a container
//! without systemd has no services, and that is a fact about the container, not a reason to show
//! nothing else the host can say.

use std::collections::HashMap;

use serde_json::Value;
use sevenshell_error::ShellError;
use sevenshell_types::{
    AccountEntry, DiskDevice, FirewallStatus, InterfaceAddress, InterfaceEntry, JournalLine, JournalTail, LoginRecord,
    PolicyAction, Protocol, RouteEntry, ServiceEntry, SystemListener, SystemOverview,
};

use crate::Core;
use crate::monitor::{SAMPLE_TIMEOUT, first, groups, mounts_from_df, os_release_value};

/// The service list: every unit, running or not.
///
/// `--all` is deliberate — "sshd is stopped" is exactly the fact a system panel exists to show, and
/// a list of only active units hides it. `--no-legend` drops the header and the "N loaded units
/// listed" footer so the parser does not have to know either wording, and `--plain` keeps the
/// bullet and tree glyphs out of a table that is about to be read as columns.
pub(crate) const SERVICE_COMMAND: &str = "systemctl list-units --type=service --all --no-pager --no-legend --plain";

/// Which of those units start at boot, and in the host's own vocabulary.
///
/// A unit *file* list, which is why it is a second read rather than a column of the first: a
/// transient unit has no file and no boot state, and merging by name is what leaves that absence a
/// `None` instead of inventing `disabled` for it. Two columns are printed after the name — the
/// state and the vendor preset — and only the state is the answer: `masked enabled` means "masked
/// now, would have been enabled by the preset", and reading the preset as the state would claim a
/// masked unit starts at boot.
pub(crate) const UNIT_FILES_COMMAND: &str = "systemctl list-unit-files --type=service --no-pager --no-legend --plain";

/// The account's crontab, as written.
///
/// `|| true` because an empty crontab exits non-zero on many hosts — `no crontab for root` is an
/// answer ("nothing scheduled"), not a failure, and a read that treated it as one would turn every
/// machine with no jobs into a machine whose cron could not be read.
pub(crate) const CRONTAB_COMMAND: &str = "crontab -l 2>/dev/null || true";

/// The login table: the last twenty sessions, wide enough that a long address is not truncated.
///
/// `-w` is the column width; without it `last` cuts the host column to fit an eighty-column
/// terminal, and a cut address or a cut kernel release is a fact the page can no longer show.
pub(crate) const LOGIN_COMMAND: &str = "last -n 20 -w";

/// The firewall's own status line, for the host that runs ufw.
pub(crate) const UFW_COMMAND: &str = "ufw status";

/// The firewall's own state, for the host that runs firewalld.
pub(crate) const FIREWALLD_COMMAND: &str = "firewall-cmd --state";

/// The mounted file systems with their usage, byte-for-byte the command the monitor samples.
///
/// The same tool and the same flags on purpose: the panel's usage rings must agree with the
/// monitor's disk list, and two copies of a `df` invocation is how one of them comes to count
/// blocks differently.
pub(crate) const MOUNT_COMMAND: &str = "df -kP";

/// The block devices, as JSON.
///
/// `-J` rather than the column output because a model name contains spaces and a recursive
/// partition tree is not something a column parser should be re-inventing; the host already knows
/// the shape and will say it.
pub(crate) const DISK_COMMAND: &str = "lsblk -J -o NAME,SIZE,TYPE,MOUNTPOINT,FSTYPE,MODEL";

/// The account table.
///
/// `getent` rather than `cat /etc/passwd` because a host may keep accounts in LDAP or SSSD, and a
/// panel that lists only the local file would be answering a different question from the one it
/// shows.
pub(crate) const ACCOUNT_COMMAND: &str = "getent passwd";

/// Who is logged in right now — the other half of [`ACCOUNT_COMMAND`]'s table.
pub(crate) const WHO_COMMAND: &str = "who";

/// The interfaces, as JSON: names, states, hardware addresses and the two byte counters.
pub(crate) const INTERFACE_COMMAND: &str = "ip -j addr show";

/// The route table, as JSON: the default gateway and everything beside it.
pub(crate) const ROUTE_COMMAND: &str = "ip -j route show";

/// The TCP ports the host is listening on, with whatever process holds each.
///
/// `-H` drops the header the parser would otherwise have to recognise, and `-tlnp` asks exactly
/// the listener question: TCP, listening, with owning processes. A process under another account
/// is not named without root — the row arrives with its address and port and an empty name, which
/// is what the field's empty value means rather than an error to fix.
pub(crate) const LISTEN_COMMAND: &str = "ss -H -tlnp";

/// The resolver's own file: the nameservers are what "can this machine resolve a name" asks.
pub(crate) const RESOLVER_COMMAND: &str = "cat /etc/resolv.conf";

/// The distribution, as the file announces itself.
pub(crate) const OS_RELEASE_COMMAND: &str = "cat /etc/os-release";

/// The kernel release, which `uname -r` answers without the rest of the `uname` line.
pub(crate) const KERNEL_COMMAND: &str = "uname -r";

/// Seconds since boot, from the kernel's own counter.
pub(crate) const UPTIME_COMMAND: &str = "cat /proc/uptime";

/// The host's timezone as it reports it.
pub(crate) const TIMEZONE_COMMAND: &str = "timedatectl show -p Timezone --value";

/// The journal's tail, with the count left for [`journal_command`] to format as a number.
///
/// `short-iso` because the timestamp has to be one a person recognises and one this side can tell
/// apart from a message without guessing at widths; `--no-pager` because there is no terminal on
/// the other end to page into.
pub(crate) const JOURNAL_COMMAND: &str = "journalctl --no-pager -o short-iso";

/// The least and most journal lines one read may ask for.
///
/// The floor is what makes a tail worth the round trip; the ceiling is what keeps a panel from
/// pulling a megabyte of journal through somebody's uplink because a caller asked for a million.
const JOURNAL_LINES_MIN: usize = 20;
const JOURNAL_LINES_MAX: usize = 500;

/// The journal levels a read can be narrowed to, and what `journalctl -p` calls each of them.
///
/// A closed set rather than a pass-through: `-p` takes a severity name, and a name assembled from
/// whatever a caller sent is exactly the value-from-outside this module does not have. The second
/// column is the tool's own spelling — `warn` is what a person types and `warning` is what
/// `journalctl` answers to — so the mapping lives here once rather than in the caller.
///
/// `-p` selects that level *and everything worse*, which is the reading the panel's filter means:
/// "show me the errors" includes the failures that stopped the machine.
const JOURNAL_PRIORITIES: [(&str, &str); 4] = [
    ("err", "err"),
    ("warn", "warning"),
    ("info", "info"),
    ("debug", "debug"),
];

/// The tool's own name for a level this build accepts, or `None` for one it does not.
fn journal_priority(asked: &str) -> Option<&'static str> {
    let asked = asked.trim();
    JOURNAL_PRIORITIES
        .iter()
        .find(|(name, _)| *name == asked)
        .map(|(_, tool)| *tool)
}

/// What one overview read runs: every section behind a marker line.
///
/// Assembled from the constants rather than written out again so the panel and the journal read ask
/// the host the same questions. `2>/dev/null` on each command is the same decision the monitor
/// makes: a host that does not know one of these tools is a normal host, and its complaint belongs
/// on stderr rather than in the middle of a section the parser is reading.
fn overview_command() -> String {
    format!(
        "\
echo '@@services'
{SERVICE_COMMAND} 2>/dev/null
echo '@@unit-files'
{UNIT_FILES_COMMAND} 2>/dev/null
echo '@@crontab'
{CRONTAB_COMMAND}
echo '@@logins'
{LOGIN_COMMAND} 2>/dev/null
echo '@@ufw'
{UFW_COMMAND} 2>/dev/null
echo '@@firewalld'
{FIREWALLD_COMMAND} 2>/dev/null
echo '@@disks'
{DISK_COMMAND} 2>/dev/null
echo '@@mounts'
{MOUNT_COMMAND} 2>/dev/null
echo '@@accounts'
{ACCOUNT_COMMAND} 2>/dev/null
echo '@@who'
{WHO_COMMAND} 2>/dev/null
echo '@@interfaces'
{INTERFACE_COMMAND} 2>/dev/null
echo '@@routes'
{ROUTE_COMMAND} 2>/dev/null
echo '@@listeners'
{LISTEN_COMMAND} 2>/dev/null
echo '@@resolver'
{RESOLVER_COMMAND} 2>/dev/null
echo '@@os'
{OS_RELEASE_COMMAND} 2>/dev/null
echo '@@kernel'
{KERNEL_COMMAND} 2>/dev/null
echo '@@uptime'
{UPTIME_COMMAND} 2>/dev/null
echo '@@timezone'
{TIMEZONE_COMMAND} 2>/dev/null
"
    )
}

/// The journal read, with the count as a number this file produced and the narrowings proved.
///
/// The count is clamped first and formatted second, so even a value that reached here from outside
/// is digits by the time a shell sees it. That is the same rule the process detail's pid lives by:
/// nothing a person typed is ever assembled into a command.
///
/// The two narrowings keep that rule rather than making an exception to it. A unit name is
/// rendered without quotes because it cannot contain anything quoting would be needed for — but
/// only after [`is_unit_name`] has said so, so the property is checked here rather than assumed
/// here. A level is one of the constants in [`JOURNAL_PRIORITIES`] by the time its tool spelling
/// is formatted in. A value that fails either check is refused before this function is called, so
/// what a string this function builds can contain is only what a unit name may contain.
///
/// The unit filter is the tool's own `-u`, which narrows to that unit's messages and drops the
/// kernel's. That is the question the filter asks; a caller who wants the whole record asks for no
/// unit, and the two narrowings are independent so a unit and a level can be asked together.
fn journal_command(lines: usize, unit: Option<&str>, priority: Option<&str>) -> String {
    let mut command = format!("{JOURNAL_COMMAND} -n {lines}");
    if let Some(unit) = unit.filter(|unit| is_unit_name(unit)) {
        command.push_str(&format!(" -u {unit}"));
    }
    if let Some(tool) = priority.and_then(journal_priority) {
        command.push_str(&format!(" -p {tool}"));
    }
    command.push_str(" 2>/dev/null");
    command
}

/// The journal window a caller asked for, brought inside what one read may fetch.
fn clamp_journal_lines(asked: usize) -> usize {
    asked.clamp(JOURNAL_LINES_MIN, JOURNAL_LINES_MAX)
}

impl Core {
    /// Everything the system panel's first page shows, in one read.
    ///
    /// A section the host could not answer stays empty rather than failing the whole overview,
    /// because the sections are independent questions: a host with no `ip` still has disks and
    /// accounts, and the page draws an empty table where a fact is missing.
    pub async fn system_overview(&self, handle: &str) -> Result<SystemOverview, ShellError> {
        let session = self.registry.session_of(handle).await?;
        let outcome = session.exec(&overview_command(), SAMPLE_TIMEOUT).await?;

        Ok(parse_overview(&outcome.stdout))
    }

    /// The journal's tail, cut to what was asked for and optionally narrowed by unit and level.
    ///
    /// Its own command rather than part of the overview because the page that shows it is opened on
    /// purpose and the page that does not should not pay for two hundred lines it will not draw.
    ///
    /// The two narrowings are judged here, before anything runs, and a value this build does not
    /// accept is refused with the same shape as a refused service verb. The order matters: the
    /// judgement is what makes the command text safe, so it cannot be left to the formatter below
    /// to skip a bad value silently — a filter that quietly widened to the whole journal would be
    /// answering a question nobody asked while looking like it honoured theirs.
    pub async fn journal_tail(
        &self,
        handle: &str,
        lines: usize,
        unit: Option<&str>,
        priority: Option<&str>,
    ) -> Result<JournalTail, ShellError> {
        let unit = match unit.map(str::trim).filter(|unit| !unit.is_empty()) {
            Some(unit) if !is_unit_name(unit) => {
                return Err(ShellError::app_unsupported("that is not a unit name"));
            }
            unit => unit,
        };
        let priority = match priority.map(str::trim).filter(|priority| !priority.is_empty()) {
            Some(asked) if journal_priority(asked).is_none() => {
                return Err(ShellError::app_unsupported("that is not a journal level"));
            }
            asked => asked,
        };

        let lines = clamp_journal_lines(lines);
        let session = self.registry.session_of(handle).await?;
        let outcome = session
            .exec(&journal_command(lines, unit, priority), SAMPLE_TIMEOUT)
            .await?;

        Ok(parse_journal(&outcome.stdout))
    }

    /// Starts, restarts or stops one service, after the policy verdict for it.
    ///
    /// The unit name is the only value a person can put into this command, so it is the one thing
    /// judged before anything runs: a name is accepted only when it is shaped exactly like a
    /// systemd unit — letters, digits, and the `@ . : _ -` a real unit uses — which leaves no room
    /// for a shell metacharacter to hide in. The verb comes from a closed set; asking for one this
    /// build has no command for is refused before the session is even read.
    ///
    /// The order is the container gate's: verb, protocol, policy decision (so a `Deny` is answered
    /// before any socket), then the connection.
    pub async fn service_action(
        &self,
        session_id: &str,
        handle: &str,
        unit: &str,
        verb: &str,
        acknowledged: bool,
    ) -> Result<(), ShellError> {
        let verb = verb.trim().to_ascii_lowercase();
        let allowed = ["start", "stop", "restart", "reload", "enable", "disable"];
        if !allowed.contains(&verb.as_str()) {
            return Err(ShellError::app_unsupported("that service action does not exist"));
        }
        if !is_unit_name(unit) {
            return Err(ShellError::app_unsupported("that is not a unit name"));
        }

        let session = self.session(session_id)?;
        if !matches!(session.protocol, Protocol::Ssh | Protocol::LinuxDesk) {
            return Err(ShellError::app_unsupported("service actions belong to an SSH session"));
        }

        let verdict = sevenshell_policy::service_action(&verb);
        let saved = self.session_policy_target(session_id);
        let target = saved.as_ref().map(|saved| saved.as_target()).unwrap_or_default();
        let decision = self.policy_decision(
            &format!("service.{verb}"),
            &verdict,
            target,
            Some(session_id),
            Some(unit),
        );
        match decision.action {
            PolicyAction::Deny => return Err(ShellError::policy_denied(&format!("service.{verb}"))),
            PolicyAction::Ask if !acknowledged => {
                let rule = verdict
                    .reasons
                    .first()
                    .map(|reason| reason.rule_id.as_str())
                    .unwrap_or("service.unknown");
                return Err(ShellError::policy_approval_required(rule));
            }
            _ => {}
        }

        let remote = self.registry.session_of(handle).await?;
        // `--no-pager` keeps the answer to one line; the verb and the unit are both from closed
        // sets by the time they reach here, so nothing typed becomes syntax.
        let command = format!("systemctl {verb} --no-pager {unit}");
        let outcome = remote.exec(&command, SERVICE_TIMEOUT).await?;
        match outcome.exit_code {
            Some(0) => Ok(()),
            _ => {
                let detail = if outcome.stderr.trim().is_empty() {
                    format!("exit code {:?}", outcome.exit_code)
                } else {
                    outcome.stderr.trim().to_owned()
                };
                Err(ShellError::service_action_failed(detail))
            }
        }
    }
}

/// Whether a string is shaped like a systemd unit name and nothing else.
///
/// The whitelist is the point: every character a shell treats specially is absent from it, so a
/// name that passes cannot change what the command means — it can only name a unit.
pub(crate) fn is_unit_name(unit: &str) -> bool {
    if unit.is_empty() || unit.chars().count() > UNIT_NAME_MAX {
        return false;
    }
    unit.chars()
        .all(|character| character.is_ascii_alphanumeric() || matches!(character, '@' | '.' | ':' | '_' | '-'))
}

/// The longest unit name systemd itself allows, which is what this accepts.
const UNIT_NAME_MAX: usize = 256;

/// How long a service verb gets. Restarting a database can take a while; the command is expected
/// to come back, and one that does not is the failure this bounds.
const SERVICE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// The overview an answer describes, section by section.
///
/// Pure, and split out from the call above so each parser can be tested against text a real host
/// produced rather than against a lab full of distributions.
pub(crate) fn parse_overview(stdout: &str) -> SystemOverview {
    let mut overview = parse_overview_sections(stdout);

    let groups = groups(stdout);
    let section = |name: &str| groups.get(name).map(|lines| lines.join("\n")).unwrap_or_default();
    // Option-typed where "the marker never arrived" must stay distinguishable from "it arrived and
    // said nothing": the firewall is the one read whose answer is a shape rather than a list.
    let optional = |name: &str| groups.get(name).map(|lines| lines.join("\n"));

    let mut services = parse_services(&section("services"));
    attach_enabled(&mut services, &parse_unit_files(&section("unit-files")));

    overview.services = services;
    overview.disks = parse_lsblk(&section("disks"));
    overview.accounts = parse_accounts(&section("accounts"), &section("who"));
    overview.interfaces = parse_interfaces(&section("interfaces"));
    overview.routes = parse_routes(&section("routes"));
    overview.listeners = parse_listeners(&section("listeners"));
    overview.dns = parse_resolv(&section("resolver"));
    overview.crontab = parse_crontab(&section("crontab"));
    overview.logins = parse_logins(&section("logins"));
    overview.firewall = parse_firewall(optional("ufw").as_deref(), optional("firewalld").as_deref());
    overview.mounts = mounts_from_df(&section("mounts"));
    overview
}

/// The four scalars of the overview, from the four markers that carry them.
///
/// The list-shaped fields are left empty here on purpose: this is the half of the parse that
/// describes the machine rather than what is on it, and [`parse_overview`] fills the rest from the
/// same text.
pub(crate) fn parse_overview_sections(stdout: &str) -> SystemOverview {
    let groups = groups(stdout);

    let distribution = groups
        .get("os")
        .and_then(|lines| os_release_value(lines, "PRETTY_NAME"));
    let kernel = first(&groups, "kernel")
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    let uptime_seconds = first(&groups, "uptime").and_then(uptime_seconds).unwrap_or(0);
    let timezone = first(&groups, "timezone")
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);

    SystemOverview {
        services: Vec::new(),
        disks: Vec::new(),
        accounts: Vec::new(),
        interfaces: Vec::new(),
        routes: Vec::new(),
        listeners: Vec::new(),
        dns: Vec::new(),
        crontab: Vec::new(),
        logins: Vec::new(),
        firewall: None,
        mounts: Vec::new(),
        distribution,
        kernel,
        uptime_seconds,
        timezone,
    }
}

/// The seconds `/proc/uptime` puts first, truncated to whole seconds.
///
/// The file reports hundredths; the panel shows days and hours, so the fraction is dropped rather
/// than rounded up — a machine that has been up for 59.9 seconds has not been up for a minute.
fn uptime_seconds(line: &str) -> Option<u64> {
    let seconds: f64 = line.split_whitespace().next()?.parse().ok()?;
    (seconds.is_finite() && seconds >= 0.0).then_some(seconds as u64)
}

/// The services `systemctl list-units` listed.
///
/// The columns are name, load, active, sub and description; the description is the rest of the line
/// and may contain any number of spaces, so only the first four fields are split off. A unit name
/// never contains a space, which is why this direction is the safe one.
///
/// The `●` bullet is stripped when it is there even though `--plain` asks for neither the bullet
/// nor the tree: this parser is also what a person's own `systemctl` output pasted into a bug
/// report would look like, and a name of `●` would be a column-wide lie.
pub(crate) fn parse_services(text: &str) -> Vec<ServiceEntry> {
    let mut out = Vec::new();

    for line in text.lines() {
        let line = line.trim();
        let line = match line.strip_prefix('●') {
            Some(rest) => rest.trim_start(),
            None => line,
        };
        if line.is_empty() {
            continue;
        }

        let mut fields = line.split_whitespace();
        let Some(name) = fields.next() else {
            continue;
        };
        // The footer `--no-legend` already suppresses, and a header from a systemctl that ignored
        // it: both begin with something that is not a unit name.
        if name.parse::<u64>().is_ok() || name == "UNIT" {
            continue;
        }

        let (Some(load), Some(active), Some(sub)) = (fields.next(), fields.next(), fields.next()) else {
            continue;
        };

        out.push(ServiceEntry {
            name: name.to_owned(),
            load: load.to_owned(),
            active: active.to_owned(),
            sub: sub.to_owned(),
            description: fields.collect::<Vec<_>>().join(" "),
            // Filled by [`attach_enabled`] from the unit-file list; a unit that list does not name
            // keeps this `None`, which is the honest answer for a transient unit.
            enabled: None,
        });
    }

    out
}

/// The boot state of each unit file `systemctl list-unit-files` listed, as `(name, state)` pairs.
///
/// The second column is the state and the third is the vendor preset, and they are different
/// questions: `masked   enabled` is a unit that the preset would enable and an administrator
/// masked. The name never contains a space, so splitting on whitespace is safe in this direction —
/// and the preset is simply never read.
///
/// The header a systemctl that ignored `--no-legend` prints anyway, and the `N unit files listed.`
/// footer, are skipped by shape: a unit name is not the word `UNIT` and does not begin with a
/// count.
pub(crate) fn parse_unit_files(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();

    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }

        let mut fields = line.split_whitespace();
        let Some(name) = fields.next() else {
            continue;
        };
        if name == "UNIT" || name.parse::<u64>().is_ok() {
            continue;
        }
        let Some(state) = fields.next() else {
            continue;
        };

        out.push((name.to_owned(), state.to_owned()));
    }

    out
}

/// Sets each service's boot state from the unit-file list, by unit name.
///
/// A unit the file list does not mention keeps `None`. That is not a hole to fill with `disabled`:
/// a transient or generated unit has no unit file at all, and claiming it is disabled at boot would
/// be this side inventing a state systemd never printed.
pub(crate) fn attach_enabled(services: &mut [ServiceEntry], states: &[(String, String)]) {
    let states: HashMap<&str, &str> = states
        .iter()
        .map(|(name, state)| (name.as_str(), state.as_str()))
        .collect();

    for service in services.iter_mut() {
        service.enabled = states.get(service.name.as_str()).map(|state| (*state).to_owned());
    }
}

/// The crontab's job lines: comments and blank lines gone, everything else as written.
///
/// The schedule text is the data, so a line is only trimmed — `*/5 * * * * /usr/local/bin/job`
/// keeps its spacing inside the line. Comments are dropped because they are addressed to whoever
/// edits the file, not to the person reading a panel, and an empty line in a crontab means nothing.
///
/// An assignment such as `MAILTO=""` is kept: it is part of what the crontab says, and a page that
/// silently filtered it would leave the reader wondering why a job mails nobody.
pub(crate) fn parse_crontab(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(str::to_owned)
        .collect()
}

/// The sessions `last -n 20 -w` listed, in the order it printed them.
///
/// Each line is `user tty from when status`, but the columns are padded, the date itself contains
/// spaces and either column may be a phrase (`system boot`, `still logged in`), so the line is
/// split into words first and read with what the words mean rather than by their column offsets.
/// That is also how a console login is read: its `from` column is blank, and the date starts where
/// the address would have been.
pub(crate) fn parse_logins(text: &str) -> Vec<LoginRecord> {
    text.lines().filter_map(login_record).collect()
}

/// One row of the login table, or `None` for a line that is not one.
fn login_record(line: &str) -> Option<LoginRecord> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let user = *tokens.first()?;

    // `last` closes the table with where its records begin (`wtmp begins Thu Nov 12 …`), and a
    // read of the failed-login table closes with `btmp`. A line that is not a record is not a row.
    if matches!(user, "wtmp" | "btmp") {
        return None;
    }

    // A boot record spells its terminal as two words and puts the kernel where the address would
    // be: `reboot   system boot  5.15.0-203-generic Wed Nov 18 03:18   still running`. It is kept
    // as a record rather than dropped, because "when did this machine last restart" is one of the
    // questions this table is read for.
    let (tty, mut at) = if tokens.get(1) == Some(&"system") && tokens.get(2) == Some(&"boot") {
        ("system boot".to_owned(), 3)
    } else {
        ((*tokens.get(1)?).to_owned(), 2)
    };

    // A local console login leaves the host column empty, so the first word after the terminal is
    // the weekday of the date. Anything else there is where the login came from.
    let from = match tokens.get(at) {
        Some(token) if is_weekday(token) => String::new(),
        Some(token) => {
            at += 1;
            (*token).to_owned()
        }
        None => return None,
    };

    let (start, duration, still_logged_in) = login_tail(tokens.get(at..)?)?;

    Some(LoginRecord {
        user: user.to_owned(),
        tty,
        from,
        start,
        duration,
        still_logged_in,
    })
}

/// The date and the trailing status column of a login row, split apart.
///
/// The tail is one of four shapes, and none of them is normalised: a session still up says so in
/// words (`still logged in`, or `still running` for the boot record); a session that ended carries
/// ` - ` followed by the end time and a parenthesised duration, and the end time itself is `down`
/// when the machine went down under it. Dropping the separator is the only edit, because it is the
/// table's punctuation rather than part of either value.
fn login_tail(tokens: &[&str]) -> Option<(String, String, bool)> {
    let ends_with = |suffix: &[&str]| tokens.len() >= suffix.len() && tokens[tokens.len() - suffix.len()..] == *suffix;

    for still in [&["still", "logged", "in"][..], &["still", "running"][..]] {
        if ends_with(still) {
            let start = tokens[..tokens.len() - still.len()].join(" ");
            return (!start.is_empty()).then(|| (start, still.join(" "), true));
        }
    }

    let separator = tokens.iter().position(|token| *token == "-")?;
    let start = tokens[..separator].join(" ");
    let duration = tokens[separator + 1..].join(" ");
    (!start.is_empty() && !duration.is_empty()).then_some((start, duration, false))
}

/// Whether a word is one of the weekday names `last` starts a date with.
///
/// The check exists for the blank host column, not for the date's sake: a console login's date
/// begins one column early, and a word that names a weekday is how that shows.
fn is_weekday(token: &str) -> bool {
    matches!(token, "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun")
}

/// The firewall, from whichever of the two tools answered.
///
/// ufw is asked first and wins when both answer: it is the simpler question (`Status: active` is
/// the whole state), and a host that runs both is a host where one of them is the one the
/// administrator thinks in. firewalld's `running`/`not running` is the same fact in its own words.
///
/// `None` means the read never asked — the marker line never arrived. A marker that arrived with
/// nothing under it means the tool did not answer, and that is the `installed: false` row, which is
/// a real answer the page draws as "not installed". A binary that is missing prints on stderr,
/// which the command already sent to `/dev/null`, so its absence is an empty section rather than a
/// failure — and so is ufw's `ERROR: You need to be root to run this script`, which is the same
/// empty section for the same reason: this side asked and no tool would say.
pub(crate) fn parse_firewall(ufw: Option<&str>, firewalld: Option<&str>) -> Option<FirewallStatus> {
    if let Some(status) = ufw.and_then(firewall_from_ufw) {
        return Some(status);
    }
    if let Some(status) = firewalld.and_then(firewall_from_firewalld) {
        return Some(status);
    }

    (ufw.is_some() || firewalld.is_some()).then_some(FirewallStatus {
        backend: String::new(),
        installed: false,
        active: false,
        detail: String::new(),
    })
}

/// ufw's answer: the `Status:` line, and whatever rules table follows it is not the state.
fn firewall_from_ufw(text: &str) -> Option<FirewallStatus> {
    let line = text
        .lines()
        .map(str::trim)
        .find(|line| line.to_ascii_lowercase().starts_with("status:"))?;
    let (_, state) = line.split_once(':')?;

    Some(FirewallStatus {
        backend: "ufw".to_owned(),
        installed: true,
        active: state.trim().eq_ignore_ascii_case("active"),
        detail: line.to_owned(),
    })
}

/// firewalld's answer: one word, `running` or `not running`.
fn firewall_from_firewalld(text: &str) -> Option<FirewallStatus> {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty())?;

    Some(FirewallStatus {
        backend: "firewalld".to_owned(),
        installed: true,
        active: line == "running",
        detail: line.to_owned(),
    })
}

/// The block devices `lsblk -J` described, partitions under their disks.
///
/// The tree is the host's: a partition is a child of the disk it lives on, and a holder (LUKS, LVM)
/// is a child of the partition it opened. Nothing is re-parented here, because the nesting is the
/// only place that relationship is written down.
pub(crate) fn parse_lsblk(text: &str) -> Vec<DiskDevice> {
    let Ok(value) = serde_json::from_str::<Value>(text.trim()) else {
        return Vec::new();
    };
    value
        .get("blockdevices")
        .and_then(Value::as_array)
        .map(|devices| devices.iter().filter_map(disk_device).collect())
        .unwrap_or_default()
}

fn disk_device(value: &Value) -> Option<DiskDevice> {
    let name = text_field(value, "name")?;

    Some(DiskDevice {
        name,
        size: text_field(value, "size").unwrap_or_default(),
        kind: text_field(value, "type").unwrap_or_default(),
        mount: text_field(value, "mountpoint"),
        model: text_field(value, "model"),
        filesystem: text_field(value, "fstype"),
        children: value
            .get("children")
            .and_then(Value::as_array)
            .map(|children| children.iter().filter_map(disk_device).collect())
            .unwrap_or_default(),
    })
}

/// The account table from `/etc/passwd`'s format, with `who` saying which ones are in use.
///
/// accounts whose shell is `nologin`, `false` or empty are kept rather than filtered: `sshd` and
/// `www-data` are accounts a person looking at a machine wants to see, and hiding them would make
/// the table look like the machine has fewer accounts than it does. The panel marks them; this
/// side does not decide what a reader considers interesting.
///
/// A line whose uid will not parse is not an account: the format has no such line, so it is a
/// corrupted entry or somebody else's output, and inventing a uid for it would put a row in the
/// table that the host never claimed.
pub(crate) fn parse_accounts(passwd: &str, who: &str) -> Vec<AccountEntry> {
    let logged_in = logged_users(who);

    passwd
        .lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split(':').collect();
            if fields.len() < 7 {
                return None;
            }

            let user = fields[0].trim();
            if user.is_empty() {
                return None;
            }
            let uid: u32 = fields[2].trim().parse().ok()?;
            let gid: u32 = fields[3].trim().parse().ok()?;

            Some(AccountEntry {
                user: user.to_owned(),
                uid,
                gid,
                shell: fields[6].trim().to_owned(),
                home: fields[5].trim().to_owned(),
                logged_in: logged_in.contains(&user),
                is_root: uid == 0,
            })
        })
        .collect()
}

/// The names `who` lists, one per login.
///
/// The first column is the account. Lines that begin with whitespace are the pseudo-entries for
/// boots and runlevel changes (`system boot`), whose first word is a description rather than a
/// person — and a machine with an account called `system` would otherwise look logged in.
fn logged_users(who: &str) -> Vec<&str> {
    who.lines()
        .filter(|line| !line.starts_with(char::is_whitespace))
        .filter_map(|line| line.split_whitespace().next())
        .collect()
}

/// The interfaces `ip -j addr show` described.
///
/// `operstate` rather than `flags` for the state: the flags say what the interface is configured
/// to do, and the operational state says what it is doing, which is what a person watching a link
/// go down is looking for. `UNKNOWN` is a real answer (a loopback reports it), and an absent
/// `address` is a loopback's honest answer — there is no hardware address to report.
pub(crate) fn parse_interfaces(text: &str) -> Vec<InterfaceEntry> {
    let Ok(value) = serde_json::from_str::<Value>(text.trim()) else {
        return Vec::new();
    };
    value
        .as_array()
        .map(|interfaces| interfaces.iter().filter_map(interface).collect())
        .unwrap_or_default()
}

fn interface(value: &Value) -> Option<InterfaceEntry> {
    let name = text_field(value, "ifname")?;
    let (rx_bytes, tx_bytes) = interface_counters(value);

    Some(InterfaceEntry {
        name,
        state: text_field(value, "operstate").unwrap_or_default(),
        mac: text_field(value, "address"),
        addresses: value
            .get("addr_info")
            .and_then(Value::as_array)
            .map(|addresses| addresses.iter().filter_map(interface_address).collect())
            .unwrap_or_default(),
        rx_bytes,
        tx_bytes,
    })
}

/// One `addr_info` entry: the family, the address, the prefix that gives it a network, and how the
/// host says it got there.
///
/// An entry without a `local` address is not an address this panel can show; `ip` emits those for
/// a tentative or failed address, and drawing one would put a blank row under the interface.
fn interface_address(info: &Value) -> Option<InterfaceAddress> {
    let family = text_field(info, "family")?;
    let address = text_field(info, "local")?;
    let prefix = info
        .get("prefixlen")
        .and_then(Value::as_u64)
        .and_then(|prefix| u8::try_from(prefix).ok())?;

    Some(InterfaceAddress {
        family,
        address,
        prefix,
        scope: text_field(info, "scope"),
    })
}

/// The two byte counters as `ip` reports them, under `stats64`.
///
/// A host that cannot report them is a host whose counters are zero here, which is the same answer
/// an interface that has never carried a byte gives — the contract has no way to say "unknown" for
/// these, and the page draws zeros rather than dashes for them.
fn interface_counters(value: &Value) -> (u64, u64) {
    let stats = value.get("stats64").or_else(|| value.get("stats"));
    let counter = |direction: &str| {
        stats
            .and_then(|stats| stats.get(direction))
            .and_then(|stats| stats.get("bytes"))
            .and_then(Value::as_u64)
            .unwrap_or_default()
    };

    (counter("rx"), counter("tx"))
}

/// The routes `ip -j route show` described.
///
/// The default route is the one destination the panel is usually asking about, and it is kept under
/// the name the tool gives it (`default`) rather than translated to `0.0.0.0/0`: a person reading
/// the row recognises the first, and the second would make the parser choose a family on the host's
/// behalf. A route with no `dev` — a blackhole or a reject route — keeps an empty device rather than
/// disappearing, because "traffic to this network goes nowhere on purpose" is a fact the page can
/// show.
pub(crate) fn parse_routes(text: &str) -> Vec<RouteEntry> {
    let Ok(value) = serde_json::from_str::<Value>(text.trim()) else {
        return Vec::new();
    };
    value
        .as_array()
        .map(|routes| routes.iter().filter_map(route).collect())
        .unwrap_or_default()
}

fn route(value: &Value) -> Option<RouteEntry> {
    Some(RouteEntry {
        destination: text_field(value, "dst")?,
        gateway: text_field(value, "gateway"),
        device: text_field(value, "dev").unwrap_or_default(),
        metric: value
            .get("metric")
            .and_then(Value::as_u64)
            .and_then(|metric| u32::try_from(metric).ok()),
    })
}

/// The listeners `ss -H -tlnp` listed.
///
/// The columns before the process are space-free — state, both queues, the local and the peer
/// `address:port` — so the first five fields split on whitespace without risk, and everything
/// after the fifth is the process column, which may carry a name with a space in it. A row that
/// is not a listener is skipped by its state word rather than trusted: a header from an `ss` that
/// ignored `-H` begins with `State`, and a line pasted in from a fuller listing begins with
/// something else again.
pub(crate) fn parse_listeners(text: &str) -> Vec<SystemListener> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            let mut fields = line.split_whitespace();
            if fields.next() != Some("LISTEN") {
                return None;
            }
            let _recv = fields.next()?;
            let _send = fields.next()?;
            let local = fields.next()?;
            let _peer = fields.next()?;
            let process = fields.collect::<Vec<_>>().join(" ");

            let (address, port) = local_address_port(local)?;
            Some(SystemListener {
                port,
                address,
                process: process_name(&process),
            })
        })
        .collect()
}

/// Splits a listener's local column into the address and the port, from the last colon.
///
/// The last colon is the split that works for every shape `ss` prints: `0.0.0.0:22`,
/// `127.0.0.1:631`, `[::]:22`, `[::ffff:10.0.0.1]:8080` all keep their address whole on the left
/// of it. The IPv6 brackets come off — they are the printer's quoting, not part of the address —
/// and anything whose tail is not a port is not a listener row at all.
fn local_address_port(local: &str) -> Option<(String, u16)> {
    let (address, port) = local.rsplit_once(':')?;
    let port = port.parse::<u16>().ok()?;
    let address = address.trim_matches(['[', ']']).to_owned();
    Some((address, port))
}

/// The first process name in a `users:(("sshd",pid=918,fd=3))` column.
///
/// The column can name several holders, comma-separated inside one `users:`; the first is what
/// the row shows, and the `pid`/`fd` stay behind on purpose — they are the kernel's bookkeeping,
/// not what a person picks out of a services window. A column that names nobody — a process under
/// another account, `ss` without the sight — stays empty rather than becoming a guess.
fn process_name(column: &str) -> String {
    let Some(start) = column.find("(\"") else {
        return String::new();
    };
    let after = &column[start + 2..];
    match after.find('"') {
        Some(end) => after[..end].to_owned(),
        None => String::new(),
    }
}

/// The nameservers `/etc/resolv.conf` names.
///
/// Comments are stripped by field rather than by line, because the file's own grammar puts a
/// comment after the value on the same line often enough. A `nameserver` with nothing after it is
/// not an address and is dropped; the resolver would ignore it too.
pub(crate) fn parse_resolv(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            (fields.next()? == "nameserver").then_some(())?;
            let address = fields.next()?;
            (!address.starts_with(['#', ';'])).then(|| address.to_owned())
        })
        .collect()
}

/// The journal's tail, line by line.
///
/// A line that begins with a timestamp is an entry; a line that does not is the continuation of the
/// entry above it, which is how the journal prints a message that contains a newline. A
/// continuation with no entry above it belongs to something this read started in the middle of and
/// is skipped rather than promoted into an entry with an invented time.
///
/// `-- Logs begin at …` and `-- No entries --` are the tool talking about the journal rather than
/// the journal itself, and neither is a line. The second one is still an answer: a host with an
/// empty journal has a readable journal.
pub(crate) fn parse_journal(text: &str) -> JournalTail {
    let mut lines: Vec<JournalLine> = Vec::new();

    for raw in text.lines() {
        let raw = raw.trim_end();
        if raw.trim().is_empty() || raw.starts_with("-- ") {
            continue;
        }

        match journal_line(raw) {
            Some(line) => lines.push(line),
            None => {
                if let Some(last) = lines.last_mut() {
                    last.message.push('\n');
                    last.message.push_str(raw.trim());
                }
            }
        }
    }

    JournalTail {
        lines,
        // Empty output is a command that failed, was refused, or is not installed; the tool's own
        // `-- No entries --` is non-empty output and is a readable, empty journal.
        available: !text.trim().is_empty(),
    }
}

/// One journal entry, in the shape `-o short-iso` prints:
///
/// ```text
/// 2026-11-18T03:16:46+0800 web-1 sshd[1787]: Accepted publickey for alice from 192.168.1.5
/// ```
///
/// The timestamp is kept verbatim rather than parsed into a date, because the host's clock is what
/// this page is about and a timestamp this side reformatted would be this side's timezone.
fn journal_line(raw: &str) -> Option<JournalLine> {
    let raw = raw.trim_start();
    let at_end = raw.find(char::is_whitespace)?;
    let at = &raw[..at_end];
    if !looks_like_journal_time(at) {
        return None;
    }

    let rest = raw[at_end..].trim_start();
    let host_end = rest.find(char::is_whitespace)?;
    let rest = rest[host_end..].trim_start();

    // The identifier is everything before the first `: `; the message may contain more of them.
    // An identifier is one word (`sshd[1787]`, `kernel`), while a record the journal kept without
    // one puts its message where the identifier would be — and a message with a colon in it must
    // not be cut in half and read as a unit called "Accepted publickey for alice".
    let (unit, message) = match rest.split_once(": ").map(|(unit, message)| (unit.trim(), message)) {
        Some((unit, message)) if !unit.is_empty() && !unit.contains(char::is_whitespace) => {
            (unit.to_owned(), message.to_owned())
        }
        _ => (String::new(), rest.trim().to_owned()),
    };

    Some(JournalLine {
        at: at.to_owned(),
        unit,
        message,
    })
}

/// Whether a first word is a `short-iso` timestamp: `2026-11-18T03:16:46+0800`, and the
/// microsecond-precision variant of it.
///
/// Checked by shape rather than by parsing, because a continuation line is ordinary prose and a
/// date parser would be a heavier way to answer the same question.
fn looks_like_journal_time(token: &str) -> bool {
    let bytes = token.as_bytes();
    bytes.len() >= 19
        && bytes[..4].iter().all(u8::is_ascii_digit)
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[10] == b'T'
        && bytes[13] == b':'
}

/// One string field of a JSON object, trimmed, with empty and null both read as absent.
fn text_field(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use sevenshell_vault::Vault;
    use tempfile::tempdir;

    use super::*;

    /// A real `systemctl list-units --type=service --all --no-pager --no-legend --plain` answer,
    /// with a failed unit, a unit name that contains an escape, and descriptions with spaces.
    const SERVICES: &str = "\
  accounts-daemon.service        loaded active running Accounts Service
  apparmor.service               loaded active exited  Load AppArmor profiles
● auditd.service                 loaded failed failed  Security Auditing Service
  systemd-fsck@dev-disk-by\\x2duuid-6a1e.service loaded active exited File System Check on /dev/disk/by-uuid/6a1e
  user@1000.service              loaded active running User Manager for UID 1000
";

    #[test]
    fn services_are_read_by_their_first_four_columns() {
        let services = parse_services(SERVICES);

        assert_eq!(services.len(), 5);
        assert_eq!(services[0].name, "accounts-daemon.service");
        assert_eq!(services[0].load, "loaded");
        assert_eq!(services[0].active, "active");
        assert_eq!(services[0].sub, "running");
        assert_eq!(services[0].description, "Accounts Service");

        let failed = &services[2];
        assert_eq!(failed.name, "auditd.service", "the bullet is not part of the name");
        assert_eq!((failed.active.as_str(), failed.sub.as_str()), ("failed", "failed"));

        assert_eq!(services[3].name, "systemd-fsck@dev-disk-by\\x2duuid-6a1e.service");
        assert_eq!(
            services[3].description, "File System Check on /dev/disk/by-uuid/6a1e",
            "the description keeps its spaces"
        );
    }

    /// The header and footer `--no-legend` suppresses are skipped when a systemctl that ignored it
    /// prints them anyway, and an empty answer is an empty list rather than a row of blanks.
    #[test]
    fn a_service_header_or_footer_is_not_a_service() {
        let text = "\
UNIT LOAD ACTIVE SUB DESCRIPTION
  ssh.service loaded active running OpenBSD Secure Shell server
5 loaded units listed.
";

        let services = parse_services(text);
        assert_eq!(services.len(), 1);
        assert_eq!(services[0].name, "ssh.service");

        assert!(parse_services("").is_empty());
        assert!(parse_services("\n \n").is_empty());
    }

    /// A real `lsblk -J` answer: a disk with two partitions, and a second device with no children.
    const LSBLK: &str = r#"{
   "blockdevices": [
      {"name":"sda", "size":"238.5G", "type":"disk", "mountpoint":null, "fstype":null, "model":"Samsung SSD 860",
       "children":[
          {"name":"sda1", "size":"512M", "type":"part", "mountpoint":"/boot/efi", "fstype":"vfat", "model":null},
          {"name":"sda2", "size":"238G", "type":"part", "mountpoint":"/", "fstype":"ext4", "model":null}
       ]},
      {"name":"sr0", "size":"1024M", "type":"rom", "mountpoint":null, "fstype":null, "model":"DVD-RW"}
   ]
}"#;

    #[test]
    fn disks_are_read_recursively() {
        let disks = parse_lsblk(LSBLK);

        assert_eq!(disks.len(), 2);

        let sda = &disks[0];
        assert_eq!(sda.name, "sda");
        assert_eq!(sda.size, "238.5G");
        assert_eq!(sda.kind, "disk");
        assert_eq!(sda.model.as_deref(), Some("Samsung SSD 860"));
        assert_eq!(sda.mount, None);
        assert_eq!(sda.children.len(), 2, "the partitions are the disk's children");
        assert_eq!(sda.children[0].name, "sda1");
        assert_eq!(sda.children[0].mount.as_deref(), Some("/boot/efi"));
        assert_eq!(sda.children[0].filesystem.as_deref(), Some("vfat"));
        assert_eq!(sda.children[1].mount.as_deref(), Some("/"));
        assert_eq!(sda.children[1].model, None, "a partition reports no model");
        assert!(sda.children[1].children.is_empty());

        assert_eq!(disks[1].name, "sr0");
        assert_eq!(disks[1].model.as_deref(), Some("DVD-RW"));
    }

    /// A host without `lsblk`, or one whose output was cut off, is a host with no disk list rather
    /// than a failed overview.
    #[test]
    fn unreadable_disk_json_is_an_empty_list() {
        assert!(parse_lsblk("").is_empty());
        assert!(parse_lsblk("lsblk: not found").is_empty());
        assert!(parse_lsblk("{\"blockdevices\": []}").is_empty());
    }

    const PASSWD: &str = "\
root:x:0:0:root:/root:/bin/bash
daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin
alice:x:1000:1000:Alice,,,:/home/alice:/bin/bash
broken:x:notanumber:1001:Broken:/home/broken:/bin/sh
";

    const WHO: &str = "\
alice    pts/0        2026-11-18 10:12 (192.168.1.5)
         system boot  2026-11-18 09:00
root     pts/1        2026-11-18 10:13 (10.0.0.2)
";

    #[test]
    fn accounts_keep_the_ones_that_cannot_log_in_and_mark_the_ones_that_are() {
        let accounts = parse_accounts(PASSWD, WHO);

        assert_eq!(accounts.len(), 3, "the unparseable uid is not an account");

        let root = &accounts[0];
        assert_eq!(root.user, "root");
        assert_eq!((root.uid, root.gid), (0, 0));
        assert!(root.is_root);
        assert!(root.logged_in);

        let daemon = &accounts[1];
        assert_eq!(
            daemon.shell, "/usr/sbin/nologin",
            "the account is kept; whether it can log in is the panel's mark to draw"
        );
        assert!(!daemon.is_root);
        assert!(!daemon.logged_in);

        let alice = &accounts[2];
        assert_eq!((alice.uid, alice.gid), (1000, 1000));
        assert_eq!(alice.home, "/home/alice");
        assert!(alice.logged_in);
        assert!(!alice.is_root);
    }

    /// A `who` with only the boot pseudo-entry leaves nobody logged in, and an account with no
    /// password line at all is simply not in the answer.
    #[test]
    fn a_host_with_nobody_logged_in_marks_nobody_in() {
        let accounts = parse_accounts(PASSWD, "         system boot  2026-11-18 09:00\n");

        assert!(accounts.iter().all(|account| !account.logged_in));
    }

    /// A real `ip -j addr show`: a loopback with no hardware address, and an interface with both
    /// address families and the byte counters.
    const INTERFACES: &str = r#"[
 {"ifindex":1,"ifname":"lo","flags":["LOOPBACK","UP","LOWER_UP"],"mtu":65536,"operstate":"UNKNOWN",
  "addr_info":[{"family":"inet","local":"127.0.0.1","prefixlen":8,"scope":"host"},
               {"family":"inet6","local":"::1","prefixlen":128,"scope":"host"}],
  "stats64":{"rx":{"bytes":123456,"packets":100},"tx":{"bytes":123456,"packets":100}}},
 {"ifindex":2,"ifname":"eth0","flags":["BROADCAST","MULTICAST","UP","LOWER_UP"],"mtu":1500,
  "operstate":"UP","address":"52:54:00:12:34:56",
  "addr_info":[{"family":"inet","local":"192.168.1.20","prefixlen":24,"scope":"global"},
               {"family":"inet6","local":"fe80::5054:ff:fe12:3456","prefixlen":64,"scope":"link"}],
  "stats64":{"rx":{"bytes":12345678,"packets":9000},"tx":{"bytes":2345678,"packets":8000}}}
]"#;

    #[test]
    fn interfaces_carry_both_families_and_their_counters() {
        let interfaces = parse_interfaces(INTERFACES);

        assert_eq!(interfaces.len(), 2);

        let loopback = &interfaces[0];
        assert_eq!(loopback.name, "lo");
        assert_eq!(loopback.state, "UNKNOWN", "which is what a loopback reports");
        assert_eq!(loopback.mac, None, "a loopback has no hardware address");
        assert_eq!(loopback.addresses.len(), 2);
        assert_eq!(loopback.addresses[0].family, "inet");
        assert_eq!(loopback.addresses[0].address, "127.0.0.1");
        assert_eq!(loopback.addresses[0].prefix, 8);
        assert_eq!(loopback.addresses[0].scope.as_deref(), Some("host"));

        let ethernet = &interfaces[1];
        assert_eq!(ethernet.name, "eth0");
        assert_eq!(ethernet.state, "UP");
        assert_eq!(ethernet.mac.as_deref(), Some("52:54:00:12:34:56"));
        assert_eq!(ethernet.addresses[1].family, "inet6");
        assert_eq!(ethernet.addresses[1].prefix, 64);
        assert_eq!(ethernet.rx_bytes, 12_345_678);
        assert_eq!(ethernet.tx_bytes, 2_345_678);
    }

    #[test]
    fn unreadable_interface_json_is_an_empty_list() {
        assert!(parse_interfaces("").is_empty());
        assert!(parse_interfaces("ip: command not found").is_empty());
        assert!(parse_interfaces("[]").is_empty());
    }

    /// A real `ip -j route show`, default route first.
    const ROUTES: &str = r#"[
 {"dst":"default","gateway":"192.168.1.1","dev":"eth0","protocol":"dhcp","metric":100},
 {"dst":"192.168.1.0/24","dev":"eth0","protocol":"kernel","scope":"link","prefsrc":"192.168.1.20","metric":100},
 {"dst":"10.8.0.0/24","gateway":"10.8.0.1","dev":"tun0","protocol":"static"}
]"#;

    #[test]
    fn routes_keep_the_default_one() {
        let routes = parse_routes(ROUTES);

        assert_eq!(routes.len(), 3);

        let default = &routes[0];
        assert_eq!(default.destination, "default");
        assert_eq!(default.gateway.as_deref(), Some("192.168.1.1"));
        assert_eq!(default.device, "eth0");
        assert_eq!(default.metric, Some(100));

        assert_eq!(routes[1].destination, "192.168.1.0/24");
        assert_eq!(routes[1].gateway, None, "a link route has no gateway");

        assert_eq!(routes[2].device, "tun0");
        assert_eq!(routes[2].metric, None, "no metric is not metric zero");
    }

    #[test]
    fn resolver_comments_are_not_nameservers() {
        let text = "\
# Generated by NetworkManager
nameserver 192.168.1.1
nameserver 8.8.8.8 # cloudflare
; a comment
nameserver 2001:4860:4860::8888
search lan
";

        assert_eq!(parse_resolv(text), ["192.168.1.1", "8.8.8.8", "2001:4860:4860::8888"]);
        assert!(parse_resolv("").is_empty());
    }

    /// A real `ss -H -tlnp`: an IPv4 listener with a named process, the IPv6 twin of the same
    /// port, one listener whose holder the reading account cannot see, one whose name has a space
    /// in it — and a header and a non-listening row the parser has to leave where they are.
    const LISTENERS: &str = "\
LISTEN 0      128          0.0.0.0:22         0.0.0.0:*    users:((\"sshd\",pid=918,fd=3))
LISTEN 0      128             [::]:22            [::]:*    users:((\"sshd\",pid=918,fd=4))
LISTEN 0      5        127.0.0.1:631      0.0.0.0:*    users:((\"cupsd\",pid=950,fd=7))
LISTEN 0      4096        0.0.0.0:4225       0.0.0.0:*
LISTEN 0      511       127.0.0.1:8080     0.0.0.0:*    users:((\"Web Content\",pid=2043,fd=31))
State  Recv-Q  Send-Q  Local Address:Port  Peer Address:Port  Process
ESTAB  0       0       192.168.1.20:22     192.168.1.5:52344
";

    #[test]
    fn the_listeners_are_read_with_the_process_behind_each() {
        let listeners = parse_listeners(LISTENERS);

        assert_eq!(listeners.len(), 5, "the header and the ESTAB row are not listeners");

        assert_eq!(listeners[0].port, 22);
        assert_eq!(listeners[0].address, "0.0.0.0");
        assert_eq!(listeners[0].process, "sshd");

        assert_eq!(listeners[1].port, 22);
        assert_eq!(
            listeners[1].address, "::",
            "the brackets are the printer's, not the address's"
        );
        assert_eq!(listeners[1].process, "sshd");

        assert_eq!(listeners[2].address, "127.0.0.1");
        assert_eq!(listeners[2].process, "cupsd");

        assert_eq!(listeners[3].port, 4225);
        assert_eq!(
            listeners[3].process, "",
            "a process the account cannot see is not a name"
        );

        assert_eq!(listeners[4].port, 8080);
        assert_eq!(listeners[4].process, "Web Content", "a name with a space stays whole");
    }

    #[test]
    fn an_empty_or_failed_listener_answer_is_no_listeners() {
        assert!(parse_listeners("").is_empty());
        assert!(parse_listeners("ss: invalid option -- 'x'\n").is_empty());
    }

    /// The listener section rides the overview like the others: present in the joined text, read
    /// into the field, and left empty when the host answered nothing.
    #[test]
    fn the_overview_reads_the_listener_section() {
        let text = "\
@@listeners
LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:((\"sshd\",pid=918,fd=3))
@@resolver
nameserver 192.168.1.1
";

        let overview = parse_overview(text);

        assert_eq!(overview.listeners.len(), 1);
        assert_eq!(overview.listeners[0].port, 22);
        assert_eq!(overview.listeners[0].process, "sshd");

        let no_answer = parse_overview("@@resolver\nnameserver 192.168.1.1\n");
        assert!(
            no_answer.listeners.is_empty(),
            "no section is an empty list, not a failed read"
        );
    }

    /// A journal tail with the tool's own header, an ordinary entry, a message that ran over two
    /// lines, and a kernel line.
    const JOURNAL: &str = "\
-- Logs begin at Mon 2026-11-17 21:00:00 CST, end at Tue 2026-11-18 03:20:00 CST. --
2026-11-18T03:16:46+0800 web-1 systemd[1]: Starting Daily apt upgrade...
2026-11-18T03:16:47+0800 web-1 sshd[1787]: Accepted publickey for alice from 192.168.1.5 port 52344 ssh2
The fingerprint is SHA256:abcdef.
2026-11-18T03:16:48+0800 web-1 kernel: [UFW BLOCK] IN=eth0 OUT= SRC=1.2.3.4
";

    #[test]
    fn the_journal_tail_is_read_line_by_line() {
        let tail = parse_journal(JOURNAL);

        assert!(tail.available);
        assert_eq!(tail.lines.len(), 3, "the header and the continuation are not entries");

        assert_eq!(tail.lines[0].at, "2026-11-18T03:16:46+0800");
        assert_eq!(tail.lines[0].unit, "systemd[1]");
        assert_eq!(tail.lines[0].message, "Starting Daily apt upgrade...");

        assert_eq!(tail.lines[1].unit, "sshd[1787]");
        assert_eq!(
            tail.lines[1].message,
            "Accepted publickey for alice from 192.168.1.5 port 52344 ssh2\nThe fingerprint is SHA256:abcdef.",
            "a line without a timestamp continues the entry above it"
        );

        assert_eq!(tail.lines[2].unit, "kernel");
        assert_eq!(tail.lines[2].message, "[UFW BLOCK] IN=eth0 OUT= SRC=1.2.3.4");
    }

    /// A record the journal kept without an identifier prints its message where the identifier
    /// would be. The first `: ` is then part of the message, not the end of a unit name.
    #[test]
    fn a_journal_line_without_an_identifier_keeps_its_message_whole() {
        let tail = parse_journal("2026-11-18T03:16:49+0800 web-1 connection from 10.0.0.9 closed: reset by peer\n");

        assert_eq!(tail.lines.len(), 1);
        assert_eq!(tail.lines[0].unit, "");
        assert_eq!(tail.lines[0].message, "connection from 10.0.0.9 closed: reset by peer");
    }

    #[test]
    fn an_unreadable_or_empty_journal_is_not_available() {
        let empty = parse_journal("");
        assert!(!empty.available, "empty output is a command that did not answer");
        assert!(empty.lines.is_empty());

        let no_entries = parse_journal("-- No entries --\n");
        assert!(
            no_entries.available,
            "the tool answered, and the answer is that the journal is empty"
        );
        assert!(no_entries.lines.is_empty());

        let fragment = parse_journal("orphan continuation with no entry above it\n");
        assert!(fragment.available);
        assert!(
            fragment.lines.is_empty(),
            "a fragment is not promoted into an entry with an invented timestamp"
        );
    }

    /// The four scalars, from the four markers the overview command introduces.
    #[test]
    fn the_overview_scalars_are_read_by_their_markers() {
        let text = "\
@@os
NAME=\"Ubuntu\"
PRETTY_NAME=\"Ubuntu 24.04.1 LTS\"
@@kernel
6.8.0-45-generic
@@uptime
98765.43 123456.78
@@timezone
Asia/Shanghai
";

        let overview = parse_overview_sections(text);

        assert_eq!(overview.distribution.as_deref(), Some("Ubuntu 24.04.1 LTS"));
        assert_eq!(overview.kernel.as_deref(), Some("6.8.0-45-generic"));
        assert_eq!(overview.uptime_seconds, 98_765, "the fraction is not a whole second");
        assert_eq!(overview.timezone.as_deref(), Some("Asia/Shanghai"));
        assert!(overview.services.is_empty(), "this half describes the machine");
    }

    /// The overview joins the sections without letting one of them take the rest with it: an
    /// unparseable disk section leaves the services and the scalars exactly as the host said them.
    #[test]
    fn one_unreadable_section_does_not_take_the_overview_with_it() {
        let text = "\
@@services
  ssh.service loaded active running OpenBSD Secure Shell server
@@disks
lsblk: not found
@@accounts
root:x:0:0:root:/root:/bin/bash
@@who
@@interfaces
not json
@@routes
@@resolver
nameserver 192.168.1.1
@@os
PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"
@@kernel
6.1.0-18-amd64
@@uptime
1234.56 9999.99
@@timezone
Etc/UTC
";

        let overview = parse_overview(text);

        assert_eq!(overview.services.len(), 1);
        assert_eq!(overview.services[0].name, "ssh.service");
        assert!(overview.disks.is_empty());
        assert!(overview.interfaces.is_empty());
        assert!(overview.routes.is_empty());
        assert_eq!(overview.accounts.len(), 1);
        assert!(overview.accounts[0].is_root);
        assert_eq!(overview.dns, ["192.168.1.1"]);
        assert_eq!(overview.distribution.as_deref(), Some("Debian GNU/Linux 12 (bookworm)"));
        assert_eq!(overview.kernel.as_deref(), Some("6.1.0-18-amd64"));
        assert_eq!(overview.uptime_seconds, 1_234);
        assert_eq!(overview.timezone.as_deref(), Some("Etc/UTC"));
    }

    #[test]
    fn the_journal_window_is_bounded_however_much_is_asked_for() {
        assert_eq!(clamp_journal_lines(0), JOURNAL_LINES_MIN);
        assert_eq!(clamp_journal_lines(20), 20);
        assert_eq!(clamp_journal_lines(200), 200);
        assert_eq!(clamp_journal_lines(usize::MAX), JOURNAL_LINES_MAX);
    }

    // -- the journal's two narrowings ------------------------------------------------------

    /// The plain read is unchanged: a count, the constant's flags, and nothing else.
    #[test]
    fn a_journal_read_without_narrowings_is_the_count_alone() {
        assert_eq!(
            journal_command(200, None, None),
            "journalctl --no-pager -o short-iso -n 200 2>/dev/null"
        );
    }

    #[test]
    fn a_journal_read_carries_the_unit_and_the_level_it_was_narrowed_to() {
        assert_eq!(
            journal_command(500, Some("sshd.service"), Some("err")),
            "journalctl --no-pager -o short-iso -n 500 -u sshd.service -p err 2>/dev/null"
        );
        // The `@` instance units and the `-` in a name both survive, which is what the whitelist is
        // for: a real unit is spelled with the same punctuation a fabricated one would need.
        assert_eq!(
            journal_command(20, Some("getty@tty1.service"), None),
            "journalctl --no-pager -o short-iso -n 20 -u getty@tty1.service 2>/dev/null"
        );
    }

    /// `warn` is what the panel calls the level and `warning` is what the tool answers to. The
    /// mapping is this file's, so a caller never has to know the second spelling.
    #[test]
    fn each_accepted_level_maps_to_the_tool_s_own_word() {
        assert_eq!(journal_priority("err"), Some("err"));
        assert_eq!(journal_priority("warn"), Some("warning"));
        assert_eq!(journal_priority("info"), Some("info"));
        assert_eq!(journal_priority("debug"), Some("debug"));
        assert_eq!(
            journal_priority("  err  "),
            Some("err"),
            "surrounding space is not a level"
        );
    }

    #[test]
    fn a_level_outside_the_fixed_set_is_refused() {
        // Each of these would put a caller's text straight into the command if it were passed
        // through, and each of them is a way of asking for something this build does not offer.
        for asked in [
            "",
            "emerg",
            "error",
            "warning",
            "err; reboot",
            "err && reboot",
            "$(reboot)",
            "err\nreboot",
            "err 2>/dev/null; reboot",
        ] {
            assert_eq!(journal_priority(asked), None, "{asked:?} must not become a flag");
        }
    }

    /// The unit filter reuses the service verb's whitelist rather than growing a second, weaker
    /// one: everything a service action refuses is refused here too, and the formatter will not
    /// write a name that failed it.
    #[test]
    fn the_journal_refuses_the_same_names_a_service_verb_does() {
        for unit in [
            "nginx; rm -rf /",
            "nginx && reboot",
            "$(reboot)",
            "`reboot`",
            "nginx | tee /etc/passwd",
            "../etc/passwd",
            "nginx\nreboot",
            "nginx reboot",
            "",
        ] {
            assert!(!is_unit_name(unit), "{unit:?} is not a unit name");
            // Belt and braces on the formatter itself: even handed a name it should refuse, the
            // command carries no `-u` at all rather than the rejected text.
            assert_eq!(
                journal_command(20, Some(unit), None),
                "journalctl --no-pager -o short-iso -n 20 2>/dev/null",
                "{unit:?} must not reach the command"
            );
        }
    }

    /// The refusal happens in `journal_tail` itself, before the handle is resolved — which is what
    /// the code proves: a handle that names no connection would otherwise fail as a connection
    /// error, so an `APP-UNSUPPORTED` here can only come from the judgement.
    #[tokio::test]
    async fn a_journal_read_refuses_a_bad_unit_before_it_looks_for_the_connection() {
        let directory = tempdir().expect("temp dir");
        let vault = Arc::new(Vault::open_at(directory.path().join("vault.json")));
        vault.create("correct horse battery staple").expect("create");
        let (core, _events): (Arc<Core>, _) = Core::new(vault);

        let error = core
            .journal_tail("handle-that-never-existed", 200, Some("sshd; reboot"), None)
            .await
            .expect_err("a name that could change the command is refused");
        assert_eq!(error.code(), sevenshell_error::ErrorCode::AppUnsupported);

        let error = core
            .journal_tail("handle-that-never-existed", 200, None, Some("err; reboot"))
            .await
            .expect_err("a level outside the fixed set is refused");
        assert_eq!(error.code(), sevenshell_error::ErrorCode::AppUnsupported);
    }

    /// An empty narrowing is no narrowing: the panel sends what it has, and a field somebody
    /// cleared must not turn into a refusal.
    #[test]
    fn a_blank_narrowing_is_the_whole_journal() {
        let plain = journal_command(200, None, None);
        assert_eq!(journal_command(200, Some(""), None), plain);
        assert_eq!(journal_command(200, None, Some("  ")), plain);
    }

    // -- the boot state, cron, logins, the firewall and the mounts --------------------------

    /// A real `systemctl list-unit-files --type=service --no-pager --no-legend --plain` answer.
    ///
    /// Two columns follow the name and they disagree on purpose for the masked unit: the state is
    /// `masked`, the preset is `enabled`. Reading the third column would claim it starts at boot.
    const UNIT_FILES: &str = "\
apparmor.service                           enabled         enabled
apport-autoreport.service                  static          -
apport-forward@.service                    static          -
apport.service                             generated       -
autovt@.service                            alias           -
blk-availability.service                   enabled         enabled
kmod.service                               masked          enabled
";

    #[test]
    fn unit_files_carry_the_state_in_the_second_column() {
        let states = parse_unit_files(UNIT_FILES);

        assert_eq!(states.len(), 7);
        assert_eq!(states[0], ("apparmor.service".to_owned(), "enabled".to_owned()));
        assert_eq!(states[2], ("apport-forward@.service".to_owned(), "static".to_owned()));
        assert_eq!(
            states[6],
            ("kmod.service".to_owned(), "masked".to_owned()),
            "the preset column says enabled; the state is what the unit files say"
        );
    }

    /// The header and footer `--no-legend` suppresses are skipped when a systemctl that ignored it
    /// prints them anyway, and an empty answer is no states rather than a state called "".
    #[test]
    fn a_unit_file_header_or_footer_is_not_a_unit() {
        let text = "\
UNIT FILE                                  STATE           PRESET
ssh.service                                enabled         enabled
219 unit files listed.
";

        assert_eq!(
            parse_unit_files(text),
            [("ssh.service".to_owned(), "enabled".to_owned())]
        );
        assert!(parse_unit_files("").is_empty());
    }

    /// Every service that has a unit file gets its state, and one that has none keeps `None` —
    /// a transient unit has no file to read a boot state out of, and inventing `disabled` for it
    /// would be this side answering a question the host never heard.
    #[test]
    fn a_unit_with_no_unit_file_keeps_no_boot_state() {
        let mut services = parse_services(
            "  ssh.service loaded active running OpenBSD Secure Shell server\n  run-r123.service loaded active running /run/current-system\n",
        );
        attach_enabled(&mut services, &[("ssh.service".to_owned(), "enabled".to_owned())]);

        assert_eq!(services[0].enabled.as_deref(), Some("enabled"));
        assert_eq!(services[1].enabled, None);
    }

    /// A real crontab: a comment with a name in it, a job line whose schedule text must survive,
    /// an assignment, and a blank line. Only the comment and the blank line are gone.
    const CRONTAB: &str = "\
# mofang security jobs — 运维添加
*/5 * * * * /usr/local/bin/mofang-security heartbeat >> /var/log/mofang-security.log 2>&1

MAILTO=\"\"
@daily /usr/local/bin/backup.sh
";

    #[test]
    fn crontab_keeps_jobs_and_drops_comments() {
        let lines = parse_crontab(CRONTAB);

        assert_eq!(
            lines,
            [
                "*/5 * * * * /usr/local/bin/mofang-security heartbeat >> /var/log/mofang-security.log 2>&1",
                "MAILTO=\"\"",
                "@daily /usr/local/bin/backup.sh",
            ]
        );
        assert!(parse_crontab("").is_empty(), "an empty crontab is no jobs");
    }

    /// A real `last -n 20 -w` answer, all four row kinds: a session still up, one that ended with
    /// a time, the machine's own boot record, and one that ended when the machine went down.
    const LOGINS: &str = "\
root     pts/1        125.109.50.109   Wed Nov 18 10:59   still logged in
root     pts/0        125.109.50.109   Wed Nov 18 10:58 - 11:01  (00:03)
reboot   system boot  5.15.0-203-generic Wed Nov 18 03:18   still running
root     pts/3        125.109.50.109   Wed Nov 18 03:16 - down   (00:01)

wtmp begins Thu Nov 12 20:38:34 2026
";

    #[test]
    fn login_rows_read_their_kind_from_the_tail() {
        let logins = parse_logins(LOGINS);

        assert_eq!(logins.len(), 4, "the footer is not a record");
        assert_eq!(logins[0].user, "root");
        assert_eq!(logins[0].tty, "pts/1");
        assert_eq!(logins[0].from, "125.109.50.109");
        assert_eq!(logins[0].start, "Wed Nov 18 10:59");
        assert_eq!(logins[0].duration, "still logged in");
        assert!(logins[0].still_logged_in);

        assert_eq!(logins[1].start, "Wed Nov 18 10:58");
        assert_eq!(logins[1].duration, "11:01 (00:03)", "the end and its duration are kept");
        assert!(!logins[1].still_logged_in);

        let boot = &logins[2];
        assert_eq!(boot.user, "reboot");
        assert_eq!(boot.tty, "system boot", "two words, and both are the terminal");
        assert_eq!(
            boot.from, "5.15.0-203-generic",
            "the kernel sits where the address would"
        );
        assert_eq!(boot.start, "Wed Nov 18 03:18");
        assert_eq!(boot.duration, "still running");
        assert!(boot.still_logged_in);

        assert_eq!(logins[3].duration, "down (00:01)");
        assert!(!logins[3].still_logged_in);
    }

    /// A console login leaves the host column blank, so its date begins where the address would —
    /// and the weekday is how that is told from an address. A row that is only a footer, or has no
    /// date at all, is not a login.
    #[test]
    fn a_console_login_has_no_host_column() {
        let logins = parse_logins(
            "root     tty1                          Wed Nov 18 09:00 - 09:05  (00:05)\n\
             wtmp begins Thu Nov 12 20:38:34 2026\n\
             root     pts/9\n",
        );

        assert_eq!(logins.len(), 1, "the footer and the truncated row are not records");
        assert_eq!(logins[0].tty, "tty1");
        assert_eq!(logins[0].from, "", "the column is blank, which is the row's answer");
        assert_eq!(logins[0].start, "Wed Nov 18 09:00");
        assert_eq!(logins[0].duration, "09:05 (00:05)");

        assert!(parse_logins("").is_empty());
    }

    /// A real `ufw status` on an enabled host: the state line, then a rules table that is not the
    /// state. The detail is the host's own line, so the page can show `Status: active` verbatim.
    #[test]
    fn ufw_says_its_state_in_the_status_line() {
        let text = "\
Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), disabled (routed)
New profiles: skip

To                         Action      From
--                         ------      ----
22/tcp                     ALLOW IN    Anywhere
";

        let status = parse_firewall(Some(text), None).expect("ufw answered");

        assert_eq!(status.backend, "ufw");
        assert!(status.installed);
        assert!(status.active);
        assert_eq!(status.detail, "Status: active");

        let inactive = parse_firewall(Some("Status: inactive\n"), None).expect("ufw answered");
        assert!(inactive.installed);
        assert!(!inactive.active, "installed but off is not the same as missing");
        assert_eq!(inactive.detail, "Status: inactive");
    }

    /// firewalld's answer is one word, and `not running` is a tool that is there and off — which is
    /// still an installed firewall, unlike an empty section.
    #[test]
    fn firewalld_answers_with_one_word() {
        let running = parse_firewall(None, Some("running\n")).expect("firewalld answered");
        assert_eq!(running.backend, "firewalld");
        assert!(running.installed);
        assert!(running.active);
        assert_eq!(running.detail, "running");

        let stopped = parse_firewall(None, Some("not running\n")).expect("firewalld answered");
        assert!(stopped.installed);
        assert!(!stopped.active);
        assert_eq!(stopped.detail, "not running");
    }

    /// The two "nothing there" answers are different answers: a marker that arrived with nothing
    /// under it means the binary is missing (a page can say "not installed"), while a marker that
    /// never arrived means this read never asked. ufw wins when both tools answer.
    #[test]
    fn a_host_with_neither_firewall_tool_is_installed_false() {
        let missing = parse_firewall(Some(""), Some("")).expect("the question was asked");
        assert!(!missing.installed);
        assert!(!missing.active);
        assert_eq!(
            missing.backend, "",
            "no backend answered; the page reads installed instead"
        );

        assert!(
            parse_firewall(None, None).is_none(),
            "no marker is a read that never asked, not a host without a firewall"
        );

        let both = parse_firewall(Some("Status: inactive\n"), Some("running\n")).expect("someone answered");
        assert_eq!(both.backend, "ufw", "the simpler question wins");
    }

    /// The mounts come from the monitor's own `df` parser, through the panel's section text — the
    /// header is skipped, the numbers are read from the right (so a device name with spaces
    /// survives), and the header's `1024-blocks` is not a size.
    #[test]
    fn mounts_are_the_rows_the_df_parser_produced() {
        let text = "\
@@mounts
Filesystem     1024-blocks     Used Available Capacity Mounted on
tmpfs              1637300     2380   1634920       1% /run
/dev/vda1        203056560 70781636 132258540      35% /
overlay          203056560 70781636 132258540      35% /www/server/docker/rootfs/overlayfs/2ab5c1d4e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809
map -hosts              0        0         0     100% /net
";

        let overview = parse_overview(text);
        let mounts = &overview.mounts;

        assert_eq!(mounts.len(), 4, "the header is not a mount");
        assert_eq!(mounts[1].mount_point, "/");
        assert_eq!(mounts[1].filesystem, "/dev/vda1");
        assert_eq!(mounts[1].size_bytes, 203_056_560 * 1024);
        assert_eq!(mounts[1].available_bytes, 132_258_540 * 1024);
        assert!(
            mounts[2].mount_point.ends_with("6e7f809"),
            "a long overlay path is kept whole"
        );
        assert_eq!(mounts[3].filesystem, "map -hosts", "a device name may contain a space");
    }

    /// The overview wires all five new sections from their markers, and a service's boot state is
    /// merged onto the unit `list-units` reported rather than printed as a second row.
    #[test]
    fn the_overview_joins_the_new_sections_by_their_markers() {
        let text = "\
@@services
  ssh.service loaded active running OpenBSD Secure Shell server
  run-r123.service loaded active running /run/current-system
@@unit-files
ssh.service                                enabled         enabled
@@crontab
# backup
0 3 * * * /usr/local/bin/backup.sh
@@logins
root     pts/1        125.109.50.109   Wed Nov 18 10:59   still logged in
wtmp begins Thu Nov 12 20:38:34 2026
@@ufw
Status: inactive
@@firewalld
@@mounts
Filesystem     1024-blocks     Used Available Capacity Mounted on
/dev/vda1        203056560 70781636 132258540      35% /
";

        let overview = parse_overview(text);

        assert_eq!(overview.services.len(), 2);
        assert_eq!(overview.services[0].enabled.as_deref(), Some("enabled"));
        assert_eq!(overview.services[1].enabled, None);

        assert_eq!(overview.crontab, ["0 3 * * * /usr/local/bin/backup.sh"]);
        assert_eq!(overview.logins.len(), 1);
        assert_eq!(overview.logins[0].start, "Wed Nov 18 10:59");

        let firewall = overview.firewall.as_ref().expect("ufw answered");
        assert_eq!(firewall.backend, "ufw");
        assert!(!firewall.active);

        assert_eq!(overview.mounts.len(), 1);
        assert_eq!(overview.mounts[0].mount_point, "/");
    }

    // -- unit names, which are the one thing a person puts into a service command ----------

    #[test]
    fn a_unit_name_is_accepted_when_it_is_shaped_like_one() {
        for unit in [
            "sshd.service",
            "nginx",
            "getty@tty1.service",
            "nginx.service.d",
            "db-2_x:1.service",
        ] {
            assert!(is_unit_name(unit), "{unit} is a unit name");
        }
    }

    #[test]
    fn a_name_that_could_change_the_command_is_refused() {
        // Every one of these is a way to end up running something nobody asked for.
        for unit in [
            "nginx; rm -rf /",
            "nginx && reboot",
            "$(reboot)",
            "`reboot`",
            "nginx | tee /etc/passwd",
            "../etc/passwd",
            "nginx
reboot",
            "nginx reboot",
            "",
        ] {
            assert!(!is_unit_name(unit), "{unit:?} must not reach a command");
        }
    }

    #[test]
    fn a_name_longer_than_systemd_allows_is_refused() {
        let long = "a".repeat(UNIT_NAME_MAX + 1);
        assert!(!is_unit_name(&long));
        assert!(is_unit_name(&"a".repeat(UNIT_NAME_MAX)));
    }
}
