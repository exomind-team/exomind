import { sign, verify, type KeyObject } from 'node:crypto';

const actions = ['create_identity', 'manage_identity', 'grant_permission', 'mentions', 'excerpt', 'reply', 'publish'] as const;
type Operation = typeof actions[number];
type Identity = { subject: string; fingerprint: string };
type Grant = Identity & { grant: string; profile: string; operations: readonly Operation[] };
type Decision = Grant & { effect: 'grant' | 'revoke' };
type SignedDecision = Decision & { signature: string };

function payload(decision: Decision) {
  const { profile, subject, fingerprint, grant, operations, effect } = decision;
  if (!profile || !subject || !grant || !/^[0-9a-f]{64}$/.test(fingerprint)
      || !['grant', 'revoke'].includes(effect) || !Array.isArray(operations) || !operations.length
      || new Set(operations).size !== operations.length || operations.some(action => !actions.includes(action))) {
    throw new Error('授权变更无效');
  }
  return Buffer.from(JSON.stringify(['exomind/isolated-policy/1', profile, subject, fingerprint, grant, effect, [...operations].sort()]));
}

export function signDecision(secret: KeyObject, grant: Grant, effect: Decision['effect']): SignedDecision {
  if (secret.type !== 'private' || secret.asymmetricKeyType !== 'ed25519') throw new Error('签发密钥不匹配');
  const decision = { ...grant, effect };
  return { ...decision, signature: sign(null, payload(decision), secret).toString('base64') };
}

export class ProfilePolicy {
  readonly #grants = new Map<string, SignedDecision>();
  readonly #blocked = new Set<string>();
  constructor(private readonly profile: string, private readonly creator: KeyObject | null) {}

  apply(input: SignedDecision) {
    const decision = structuredClone(input);
    if (decision.profile !== this.profile || this.creator?.type !== 'public' || this.creator.asymmetricKeyType !== 'ed25519'
        || !verify(null, payload(decision), this.creator, Buffer.from(decision.signature, 'base64'))) {
      throw new Error('未确认此档案的签发者或变更内容');
    }
    const id = decision.grant;
    if (this.#blocked.has(id)) return;
    const current = this.#grants.get(id);
    if (decision.effect === 'revoke' || current && !payload(current).equals(payload(decision))) {
      this.#blocked.add(id);
      this.#grants.delete(id);
      return;
    }
    this.#grants.set(id, decision);
  }

  permits(id: string, identity: Identity, operation: Operation): boolean {
    const grant = this.#grants.get(id);
    return !!grant && grant.subject === identity.subject && grant.fingerprint === identity.fingerprint
      && grant.operations.includes(operation);
  }
}
