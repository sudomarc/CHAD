/**
 * The files that usually hold a secret.
 *
 * The policy is shared by every path that can reach the model context: the
 * tools that read a file, the tools that search the workspace, the patches
 * of Git, and the instruction files of a repository. A file that holds a
 * secret must never be read: it is refused, and it is named in the refusal.
 */

import { basename } from 'node:path';

/**
 * Whether a path names a file that holds a secret.
 *
 * The read-only policy lets the model read the files of the workspace without
 * a confirmation. A file that usually holds a secret — an environment file, a
 * private key, a registry token — must not reach the model context: it is
 * refused instead of being read.
 *
 * The check is made on the canonical target of the path: a link that points
 * to a secret is refused too.
 */
export function isSecretPath(path: string): boolean {
  const name = basename(path).toLowerCase();

  if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) {
    return true;
  }
  if (name === '.envrc' || name === '.git-credentials' || name === '.pgpass') {
    return true;
  }
  if (/\.(pem|key|p12|pfx|jks|keystore)$/.test(name)) {
    return true;
  }
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(name)) {
    return true;
  }
  if (
    [
      '.npmrc',
      '.pypirc',
      '.netrc',
      '.htpasswd',
      'credentials',
      'credentials.json',
      'secrets.json',
      'auth.json',
    ].includes(name)
  ) {
    return true;
  }
  return false;
}
