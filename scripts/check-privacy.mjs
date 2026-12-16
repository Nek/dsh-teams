import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

export function findPrivate(bytes, thirdParty = false) {
  const text = bytes.toString('utf8');
  const findings = [];
  if (/\b[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\b/i.test(text)) findings.push('possible thread ID');
  if (/\/(?:Users|home)\/[^\s/]+|\/(?:private\/)?var\/folders\//.test(text)) findings.push('local path');
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text)) findings.push('private key');
  if (/(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer [A-Za-z0-9._-]{20,}|https?:\/\/[^\s/:]+:[^\s/@]+@)|["']?(?:token|password|apiKey|api_key|secret)["']?\s*[:=]\s*["'][A-Za-z0-9_+/.=-]{24,}["']/i.test(text)) findings.push('credential');
  // Published third-party author/license metadata is not private installation data.
  if (!thirdParty && [...text.matchAll(/[A-Z0-9._%+-]+@([A-Z0-9.-]+\.[A-Z]{2,})/gi)].some(m => !/^(?:example\.(?:com|org|invalid)|users\.noreply\.github\.com)$/i.test(m[1]))) findings.push('email');
  return findings;
}

function inspect(bytes, path) {
  const thirdParty = path.startsWith('dependencies/');
  const findings = findPrivate(bytes, thirdParty);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    // Stream archive members to stdout; never extract paths into the working tree.
    const expanded = execFileSync('tar', ['-xzOf', '-'], {input: bytes, maxBuffer: 128 * 1024 * 1024});
    findings.push(...findPrivate(expanded, thirdParty));
    findings.push(...findPrivate(execFileSync('tar', ['-tzf', '-'], {input: bytes}), thirdParty));
  } else if (bytes.includes(0)) findings.push('unreviewed binary');
  if (/(^|\/)(?:\.env(?:\.|$)|\.runtime|\.(?:dsh|dhs)-team(?:[./-]|$)|teams\/)|\.(?:sqlite3?|db|pem|key)$/.test(path)) findings.push('private file');
  if (findings.length) return `${path}: ${[...new Set(findings)].join(', ')}`;
}

export function checkPrivacy(history = false) {
  const git = args => execFileSync('git', args, {maxBuffer: 128 * 1024 * 1024});
  const findings = [];
  for (const path of git(['ls-files', '-z']).toString().split('\0').filter(Boolean)) {
    const result = inspect(readFileSync(path), path);
    if (result) findings.push(result);
  }
  if (history) {
    const metadata = findPrivate(git(['log', '--all', '--format=%an <%ae>%n%cn <%ce>%n%B']));
    if (metadata.length) findings.push('Git commit metadata: '+metadata.join(', '));
    for (const line of git(['rev-list', '--objects', '--all']).toString().trim().split('\n')) {
      const [id, ...parts] = line.split(' ');
      if (git(['cat-file', '-t', id]).toString().trim() !== 'blob') continue;
      const result = inspect(git(['cat-file', 'blob', id]), parts.join(' '));
      if (result) findings.push('Git history '+result);
    }
  }
  return findings;
}
if (import.meta.main) {
  const findings = checkPrivacy(process.argv.includes('--history'));
  if (findings.length) { console.error(findings.join('\n')); process.exitCode = 1; }
  else console.log('Privacy checks passed for tracked files'+(process.argv.includes('--history') ? ' and reachable Git history.' : '.'));
}
