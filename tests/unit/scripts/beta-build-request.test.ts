// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BETA_BUILD_REQUEST_PATH,
  BetaBuildRequestError,
  resolveBetaBuildRequest,
  validateBetaCandidateIdentity,
  type BetaBuildRequestInput,
} from '../../../scripts/dev/beta-build-request';

const CANDIDATE_SHA = '85f7df92d0eccf1de624ab9220d4d8944797f28b';
const RECIPE_SHA = 'a'.repeat(40);
const REQUEST_PATH = '.github/beta-build-candidate.json';

const candidateRequest = {
  source_ref: CANDIDATE_SHA,
  expected_sha: CANDIDATE_SHA,
  expected_version: '0.6.0-beta16',
};

function pushInput(overrides: Partial<BetaBuildRequestInput> = {}): BetaBuildRequestInput {
  return {
    eventName: 'push',
    eventRef: 'refs/heads/dev-0.6',
    recipeSha: RECIPE_SHA,
    recipeHead: RECIPE_SHA,
    changedPaths: [REQUEST_PATH],
    requestText: JSON.stringify(candidateRequest),
    ...overrides,
  };
}

function dispatchInput(overrides: Partial<BetaBuildRequestInput> = {}): BetaBuildRequestInput {
  return {
    eventName: 'workflow_dispatch',
    eventRef: 'refs/heads/dev-0.6',
    recipeSha: RECIPE_SHA,
    recipeHead: RECIPE_SHA,
    dispatchInputs: candidateRequest,
    ...overrides,
  };
}

function expectCode(action: () => unknown, code: BetaBuildRequestError['code']): void {
  try {
    action();
    throw new Error(`Expected BetaBuildRequestError(${code})`);
  } catch (error) {
    expect(error).toBeInstanceOf(BetaBuildRequestError);
    expect((error as BetaBuildRequestError).code).toBe(code);
  }
}

function beta16Config() {
  return {
    identifier: 'com.exomind.app.v06.beta',
    productName: 'Exomind 0.6 beta',
    version: '0.6.0-beta16',
    build: { beforeBuildCommand: 'bun run build:web' },
    app: {
      windows: [{ label: 'main', url: 'beta.html' }],
      security: { capabilities: ['beta', 'beta-overlay'] },
    },
    bundle: { android: { versionCode: 6016 } },
  };
}

describe('Beta build request validation', () => {
  // Drives real git and a real bun subprocess in a temp repo; that is several
  // seconds of unavoidable process spawns, well over the default 5s budget on
  // a loaded machine. The assertion is about the resolved SHAs, not latency.
  it('resolves a real multi-commit push when Actions omits commit file arrays',()=>{
    const root=mkdtempSync(join(tmpdir(),'exomind-build-request-'));
    const git=(args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,stdio:'pipe'}).trim();
    try {
      git(['init','-q']);git(['config','user.name','Fixture']);git(['config','user.email','fixture@example.invalid']);
      git(['config','commit.gpgsign','false']);git(['config','core.autocrlf','false']);git(['config','core.hooksPath',join(root,'no-hooks')]);
      writeFileSync(join(root,'baseline.txt'),'baseline');git(['add','.']);git(['commit','-qm','baseline']);const before=git(['rev-parse','HEAD']);
      mkdirSync(join(root,'.github'));writeFileSync(join(root,REQUEST_PATH),JSON.stringify(candidateRequest));git(['add','.']);git(['commit','-qm','request candidate']);
      writeFileSync(join(root,'notes.txt'),'later independent commit');git(['add','.']);git(['commit','-qm','notes']);const after=git(['rev-parse','HEAD']);
      const event=join(root,'event.json'),output=join(root,'output.txt');writeFileSync(event,JSON.stringify({before,after,deleted:false,commits:[{id:after,message:'notes'}]}));
      const result=spawnSync('bun',[resolve('scripts/dev/beta-build-request.ts'),'resolve-request'],{cwd:root,windowsHide:true,encoding:'utf8',timeout:15000,
        env:{...process.env,GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/dev-0.6',GITHUB_SHA:after,GITHUB_EVENT_PATH:event,GITHUB_OUTPUT:output}});
      expect(result.stderr).toBe('');expect(result.status).toBe(0);
      expect(readFileSync(output,'utf8')).toContain(`recipe_sha=${after}`);
      expect(readFileSync(output,'utf8')).toContain(`sha=${CANDIDATE_SHA}`);
    } finally { rmSync(root,{recursive:true,force:true}); }
  }, 30_000);
  it('accepts only an explicit request-file push on dev-0.6 and preserves both SHAs', () => {
    expect(resolveBetaBuildRequest(pushInput())).toEqual({
      sourceRef: CANDIDATE_SHA,
      expectedSha: CANDIDATE_SHA,
      expectedVersion: '0.6.0-beta16',
      androidTestPackageSuffix: '',
      recipeSha: RECIPE_SHA,
    });
  });

  it('carries only a test package suffix that matches the requested Beta version', () => {
    const request=resolveBetaBuildRequest(pushInput({
      requestText:JSON.stringify({...candidateRequest,expected_version:'0.6.0-beta26',android_test_package_suffix:'beta26testci2'}),
    }));
    expect(request.androidTestPackageSuffix).toBe('beta26testci2');
    expectCode(()=>resolveBetaBuildRequest(pushInput({
      requestText:JSON.stringify({...candidateRequest,expected_version:'0.6.0-beta26',android_test_package_suffix:'beta25testci'}),
    })),'invalid_test_package_suffix');
  });

  it('keeps the checked-in Beta26 candidate on the stable Android package', () => {
    const candidate=JSON.parse(readFileSync(resolve(BETA_BUILD_REQUEST_PATH),'utf8')) as Record<string, unknown>;
    expect(candidate.source_ref).toMatch(/^[0-9a-f]{40}$/);
    expect(candidate.expected_sha).toBe(candidate.source_ref);
    const request=resolveBetaBuildRequest(pushInput({requestText:JSON.stringify(candidate)}));
    expect(request.expectedVersion).toBe(candidate.expected_version);
    expect('android_test_package_suffix' in candidate).toBe(false);
    expect(request.androidTestPackageSuffix).toBe('');
  });

  it('rejects unknown request keys with a schema-specific error', () => {
    expectCode(() => resolveBetaBuildRequest(pushInput({
      requestText: JSON.stringify({ ...candidateRequest, branch: 'dev-0.6' }),
    })), 'request_schema');
  });

  it('rejects malformed source and expected SHAs separately from a ref mismatch', () => {
    expectCode(() => resolveBetaBuildRequest(pushInput({
      requestText: JSON.stringify({ ...candidateRequest, expected_sha: 'not-a-sha' }),
    })), 'invalid_sha');
    expectCode(() => resolveBetaBuildRequest(pushInput({
      requestText: JSON.stringify({ ...candidateRequest, source_ref: 'dev-0.6' }),
    })), 'invalid_sha');
    expectCode(() => resolveBetaBuildRequest(pushInput({
      requestText: JSON.stringify({ ...candidateRequest, source_ref: 'b'.repeat(40) }),
    })), 'source_sha_mismatch');
  });

  it('rejects a noncanonical Beta version', () => {
    expectCode(() => resolveBetaBuildRequest(pushInput({
      requestText: JSON.stringify({ ...candidateRequest, expected_version: '0.6.0-beta016' }),
    })), 'invalid_version');
  });

  it('fails closed when the push branch or changed path does not identify the request', () => {
    expectCode(() => resolveBetaBuildRequest(pushInput({ eventRef: 'refs/heads/main' })), 'invalid_push_ref');
    expectCode(() => resolveBetaBuildRequest(pushInput({ changedPaths: ['README.md'] })), 'request_file_unchanged');
  });

  it('requires the checked-out workflow recipe to match the event recipe SHA', () => {
    expectCode(() => resolveBetaBuildRequest(pushInput({ recipeHead: 'c'.repeat(40) })), 'recipe_head_mismatch');
  });

  it('accepts workflow_dispatch only with the same explicit immutable request fields', () => {
    expect(resolveBetaBuildRequest(dispatchInput()).expectedSha).toBe(CANDIDATE_SHA);
    expectCode(() => resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, source_ref: 'dev-0.6' },
    })), 'invalid_sha');
    expectCode(() => resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_sha: 'bad' },
    })), 'invalid_sha');
  });

  it('checks the payload checkout SHA and Beta16 identity, including Android versionCode 6016', () => {
    const request = resolveBetaBuildRequest(pushInput());
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, beta16Config())).toBeUndefined();
    expectCode(() => validateBetaCandidateIdentity(request, RECIPE_SHA, beta16Config()), 'candidate_head_mismatch');
    expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
      ...beta16Config(), bundle: { android: { versionCode: 6017 } },
    }), 'version_code_mismatch');
    expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
      ...beta16Config(), identifier: 'com.exomind.app',
    }), 'beta_identity_mismatch');
  });
  it('accepts Beta17 only with Android versionCode 6017 and rejects reuse of 6016', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta17' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta17', bundle: { android: { versionCode: 6017 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
      ...config, bundle: { android: { versionCode: 6016 } },
    }), 'version_code_mismatch');
  });

  it('accepts Beta18 only with Android versionCode 6018 and rejects other codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta18' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta18', bundle: { android: { versionCode: 6018 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6016, 6017, 6019]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
    expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
      ...config, version: '0.6.0-beta17',
    }), 'beta_identity_mismatch');
  });

  it('accepts Beta19 only with Android versionCode 6019 and rejects other codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta19' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta19', bundle: { android: { versionCode: 6019 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6017, 6018, 6020]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });

  it('accepts Beta20 only with Android versionCode 6020 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta20' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta20', bundle: { android: { versionCode: 6020 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6018, 6019, 6021]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });

  it('accepts Beta21 only with Android versionCode 6021 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta21' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta21', bundle: { android: { versionCode: 6021 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6019, 6020, 6022]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });

  it('validates the exact current Beta config file through the immutable request identity', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta56' },
    }));
    const config = JSON.parse(readFileSync(resolve('src-tauri/tauri.beta.conf.json'), 'utf8')) as unknown;
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
  });
  it('accepts Beta22 only with Android versionCode 6022 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta22' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta22', bundle: { android: { versionCode: 6022 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6020, 6021, 6023]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta23 only with Android versionCode 6023 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta23' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta23', bundle: { android: { versionCode: 6023 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6021, 6022, 6024]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta24 only with Android versionCode 6024 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta24' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta24', bundle: { android: { versionCode: 6024 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6022, 6023, 6025]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta25 only with Android versionCode 6025 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta25' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta25', bundle: { android: { versionCode: 6025 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6023, 6024, 6026]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta26 only with Android versionCode 6026 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta26' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta26', bundle: { android: { versionCode: 6026 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6024, 6025, 6027]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta27 only with Android versionCode 6027 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta27' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta27', bundle: { android: { versionCode: 6027 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6025, 6026, 6028]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta28 only with Android versionCode 6028 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta28' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta28', bundle: { android: { versionCode: 6028 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6026, 6027, 6029]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta29 only with Android versionCode 6029 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta29' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta29', bundle: { android: { versionCode: 6029 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6027, 6028, 6030]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta30 only with Android versionCode 6030 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta30' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta30', bundle: { android: { versionCode: 6030 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6028, 6029, 6031]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta31 only with Android versionCode 6031 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta31' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta31', bundle: { android: { versionCode: 6031 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6029, 6030, 6032]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta34 only with Android versionCode 6034 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta34' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta34', bundle: { android: { versionCode: 6034 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6032, 6033, 6035]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta35 only with Android versionCode 6035 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta35' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta35', bundle: { android: { versionCode: 6035 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6033, 6034, 6036]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it.each([
    ['0.6.0-beta40', 6040],
    ['0.6.0-beta41', 6041],
    ['0.6.0-beta42', 6042],
    ['0.6.0-beta43', 6043],
    ['0.6.0-beta44', 6044],
    ['0.6.0-beta45', 6045],
    ['0.6.0-beta46', 6046],
    ['0.6.0-beta47', 6047],
    ['0.6.0-beta48', 6048],
    ['0.6.0-beta49', 6049],
    ['0.6.0-beta50', 6050],
    ['0.6.0-beta51', 6051],
    ['0.6.0-beta52', 6052],
    ['0.6.0-beta53', 6053],
    ['0.6.0-beta54', 6054],
    ['0.6.0-beta55', 6055],
    ['0.6.0-beta56', 6056],
  ] as const)('accepts %s only with Android versionCode %i and rejects adjacent codes', (version, expectedCode) => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: version },
    }));
    const config = { ...beta16Config(), version, bundle: { android: { versionCode: expectedCode } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [expectedCode - 1, expectedCode + 1]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta39 only with Android versionCode 6039 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta39' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta39', bundle: { android: { versionCode: 6039 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6037, 6038, 6040]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta38 only with Android versionCode 6038 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta38' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta38', bundle: { android: { versionCode: 6038 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6036, 6037, 6039]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta37 only with Android versionCode 6037 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta37' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta37', bundle: { android: { versionCode: 6037 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6035, 6036, 6038]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
  it('accepts Beta36 only with Android versionCode 6036 and rejects adjacent codes', () => {
    const request = resolveBetaBuildRequest(dispatchInput({
      dispatchInputs: { ...candidateRequest, expected_version: '0.6.0-beta36' },
    }));
    const config = { ...beta16Config(), version: '0.6.0-beta36', bundle: { android: { versionCode: 6036 } } };
    expect(validateBetaCandidateIdentity(request, CANDIDATE_SHA, config)).toBeUndefined();
    for (const versionCode of [6034, 6035, 6037]) {
      expectCode(() => validateBetaCandidateIdentity(request, CANDIDATE_SHA, {
        ...config, bundle: { android: { versionCode } },
      }), 'version_code_mismatch');
    }
  });
});
