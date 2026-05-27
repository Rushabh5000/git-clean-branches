#!/usr/bin/env node
'use strict';

const child_process = require('child_process');
const readline      = require('readline');

const VERSION = '1.0.0';

// ─── ANSI ─────────────────────────────────────────────────────────────────────
const isTTY  = process.stdout.isTTY;
const c      = (code, t) => isTTY ? `\x1b[${code}m${t}\x1b[0m` : t;
const bold   = t => c('1',  t);
const dim    = t => c('2',  t);
const red    = t => c('31', t);
const green  = t => c('32', t);
const yellow = t => c('33', t);
const cyan   = t => c('36', t);

// ─── Git helpers ──────────────────────────────────────────────────────────────
function git(cmd) {
  try {
    return child_process.execSync(`git ${cmd}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    return null;
  }
}

function isGitRepo() {
  return git('rev-parse --git-dir') !== null;
}

function getCurrentBranch() {
  return git('rev-parse --abbrev-ref HEAD');
}

function getMainBranch() {
  // Detect the main/master/trunk branch
  for (const name of ['main', 'master', 'trunk', 'develop']) {
    if (git(`show-ref refs/heads/${name}`) !== null) return name;
  }
  // Fallback: get HEAD of origin
  const originHead = git('remote show origin 2>/dev/null');
  if (originHead) {
    const m = originHead.match(/HEAD branch:\s+(\S+)/);
    if (m) return m[1];
  }
  return 'main';
}

function getAllBranches() {
  const out = git('branch --format=%(refname:short)');
  if (!out) return [];
  return out.split('\n').filter(Boolean);
}

function getMergedBranches(baseBranch) {
  const out = git(`branch --merged ${baseBranch} --format=%(refname:short)`);
  if (!out) return new Set();
  return new Set(out.split('\n').filter(Boolean));
}

function getBranchLastCommit(branch) {
  // Use separate git calls to avoid shell pipe/delimiter issues on Windows
  const dateOut    = git(`log -1 --format=%ci ${branch}`);
  const subjectOut = git(`log -1 --format=%s ${branch}`);
  return {
    date:    dateOut ? new Date(dateOut.trim()) : null,
    subject: (subjectOut || '').trim(),
  };
}

function deleteBranch(branch, force = false) {
  const flag = force ? '-D' : '-d';
  const result = git(`branch ${flag} ${branch}`);
  return result !== null;
}

// ─── Interactive prompt ───────────────────────────────────────────────────────
function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    rl.question(question, answer => {
      rl.close();
      resolve(answer.trim().toLowerCase());
    });
  });
}

// ─── CLI ──────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function getFlag(f) {
  const i = args.indexOf(f);
  return i !== -1 ? args[i + 1] : null;
}
function hasFlag(f) { return args.includes(f); }

if (hasFlag('--version') || hasFlag('-v')) {
  console.log(`git-clean-branches v${VERSION}`); process.exit(0);
}

if (hasFlag('--help') || hasFlag('-h')) {
  console.log(`
${bold('git-clean-branches')} — Clean up merged and stale local git branches

${bold('USAGE')}
  git-clean-branches [options]

${bold('OPTIONS')}
  --merged            Delete all branches merged into main/master (with confirmation)
  --stale <days>      Show/delete branches not touched in N days
  --base <branch>     Base branch to check merges against (default: auto-detect main/master)
  --force             Use -D (force delete) instead of -d
  --yes               Skip confirmation (non-interactive)
  --dry-run           Show what would be deleted without deleting
  --version           Show version

${bold('EXAMPLES')}
  git-clean-branches             # Interactive list of deletable branches
  git-clean-branches --merged    # Delete all merged branches
  git-clean-branches --stale 30  # Show branches older than 30 days
  git-clean-branches --merged --dry-run
  git-clean-branches --merged --yes  # No confirmation
`);
  process.exit(0);
}

// ─── Main ─────────────────────────────────────────────────────────────────────
if (!isGitRepo()) {
  console.error(red('\nNot a git repository\n')); process.exit(1);
}

const currentBranch = getCurrentBranch();
const baseBranch    = getFlag('--base') || getMainBranch();
const doMerged      = hasFlag('--merged');
const staleFlag     = getFlag('--stale');
const staleDays     = staleFlag ? parseInt(staleFlag, 10) : null;
const forceDelete   = hasFlag('--force');
const skipConfirm   = hasFlag('--yes');
const dryRun        = hasFlag('--dry-run');

// Protected branches that should never be deleted
const PROTECTED = new Set([baseBranch, 'main', 'master', 'trunk', 'develop', 'HEAD', currentBranch]);

const allBranches  = getAllBranches();
const mergedSet    = getMergedBranches(baseBranch);
const now          = Date.now();

// Build candidate list
const candidates = [];
for (const branch of allBranches) {
  if (PROTECTED.has(branch)) continue;

  const { date, subject } = getBranchLastCommit(branch);
  const daysSince = date ? Math.floor((now - date.getTime()) / (1000 * 60 * 60 * 24)) : null;
  const isMerged  = mergedSet.has(branch);
  const isStale   = staleDays !== null && daysSince !== null && daysSince >= staleDays;

  const include = (doMerged && isMerged) || (staleDays !== null && isStale) || (!doMerged && staleDays === null);
  if (!include) continue;

  candidates.push({ branch, isMerged, daysSince, subject, date });
}

console.log(`\n${bold('git-clean-branches')}  ${dim(baseBranch)}\n`);

if (!candidates.length) {
  console.log(green('  No branches to clean up.\n'));
  process.exit(0);
}

// Display
const now2 = new Date();
for (const { branch, isMerged, daysSince, subject } of candidates) {
  const mergedTag = isMerged  ? green(' [merged]')  : '';
  const staleTag  = daysSince !== null ? (daysSince > (staleDays || 30) ? yellow(` [${daysSince}d]`) : dim(` [${daysSince}d]`)) : '';
  const subj      = subject.slice(0, 40);
  console.log(`  ${cyan(branch.padEnd(30))}  ${dim(subj.padEnd(40))}${mergedTag}${staleTag}`);
}

console.log();

(async () => {
  if (dryRun) {
    console.log(dim(`  Dry run — ${candidates.length} branch(es) would be deleted\n`));
    process.exit(0);
  }

  let toDelete = candidates;

  if (!skipConfirm) {
    if (candidates.length === 1) {
      const answer = await prompt(`  Delete ${bold(candidates[0].branch)}? [y/N] `);
      if (answer !== 'y') { console.log(dim('\n  Cancelled.\n')); process.exit(0); }
    } else {
      const answer = await prompt(`  Delete all ${bold(String(candidates.length))} branches listed above? [y/N/list] `);
      if (answer === 'list') {
        // Per-branch interactive mode
        toDelete = [];
        for (const c of candidates) {
          const a = await prompt(`    Delete ${cyan(c.branch)}? [y/N] `);
          if (a === 'y') toDelete.push(c);
        }
        if (!toDelete.length) { console.log(dim('\n  Nothing deleted.\n')); process.exit(0); }
      } else if (answer !== 'y') {
        console.log(dim('\n  Cancelled.\n')); process.exit(0);
      }
    }
  }

  console.log();
  let deleted = 0, errored = 0;
  for (const { branch, isMerged } of toDelete) {
    const ok = deleteBranch(branch, forceDelete || !isMerged);
    if (ok) {
      console.log(`  ${green('✓')} Deleted ${cyan(branch)}`);
      deleted++;
    } else {
      console.log(`  ${red('✗')} Failed to delete ${cyan(branch)} — use ${dim('--force')} or check if it has unmerged commits`);
      errored++;
    }
  }

  console.log();
  if (deleted > 0)  console.log(dim(`  ${deleted} branch(es) deleted`));
  if (errored > 0)  console.log(red(`  ${errored} failed`));
  console.log();

  process.exit(errored > 0 ? 1 : 0);
})();
