"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  parseSourceCommitRemediationManifest,
  validateCommitMetadata,
  validateAgentEventSnapshot
} = require("./agent-event-audit");
const { renderEventMetadata } = require("./agent-event-metadata");

function renderLegacyEventMetadata(value) {
  const record = { schemaVersion: 1, ...value };
  return [
    "<!-- agent-event:v1 -->",
    "```json",
    JSON.stringify(record, null, 2),
    "```",
    "<!-- /agent-event:v1 -->"
  ].join("\n");
}

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/agent-event-remediations.json"), "utf8"));
const historicalRecords = manifest.sourceCommitRemediations;
const pr513Records = manifest.pr513SourceCommitRemediations;
const records = [...historicalRecords, ...pr513Records];
const bySha = sha => records.find(record => record.commitSha === sha);
function commitFor(record) {
  const metadata = record.originalEventMetadata;
  return {
    sha: record.commitSha,
    committedAt: record.sourceCommittedAt,
    message: [
      "governance: immutable source commit",
      "",
      "Task-Id: " + metadata.taskId,
      "Execution-Id: " + metadata.executionId,
      "Event-Id: " + metadata.eventId,
      "Occurred-At: " + metadata.occurredAt
    ].join("\n")
  };
}
function clone(value) { return structuredClone(value); }
function parse(value) {
  const errors = [];
  const parsed = parseSourceCommitRemediationManifest(value, errors);
  return { parsed, errors };
}
function snapshot(commits = records.map(commitFor)) {
  const activationSha = "a".repeat(64);
  const trailerActivationSha = "b".repeat(64);
  const prCreatedAt = "2026-12-16T01:59:00Z";
  const pr524HeadSha = "47c9718bf4ec55d5568b645b821bd99155f18fbc0de36261b2dbf57f38f66314";
  const pr524MergeSha = "f5a41899431d994d9129f9b24d94820cb1954bc841aa5e51e5d67354176492bc";
  const pr524Event = {
    taskId: "issue-521",
    executionId: "exec-521-aligned-digital-row-pr-open",
    eventId: "evt-521-digital-row-pr-updated",
    occurredAt: "2026-12-16T06:52:53Z",
    runId: null,
    recordedAt: "2026-12-16T07:21:36Z"
  };
  return {
    issues: [],
    comments: [],
    workflowRuns: [],
    pullRequests: [
      {
        number: 380,
        mergedAt: "2026-01-01T00:00:00Z",
        mergeCommitSha: activationSha,
        mergeCommit: { sha: activationSha, committedAt: "2026-01-01T00:00:00Z", message: "" }
      },
      {
        number: 437,
        mergedAt: "2026-12-15T08:41:27Z",
        mergeCommitSha: trailerActivationSha,
        mergeCommit: {
          sha: trailerActivationSha,
          committedAt: "2026-12-15T08:41:27Z",
          message: [
            "governance: activate merge commit trailer checks",
            "",
            "Task-Id: issue-437",
            "Execution-Id: exec-437-trailer-activation",
            "Event-Id: evt-437-trailer-activation",
            "Occurred-At: 2026-12-15T08:41:26Z"
          ].join("\n")
        }
      },
      {
        number: 481,
        createdAt: prCreatedAt,
        mergedAt: null,
        eventTracked: true,
        headSha: historicalRecords[1].commitSha,
        body: renderEventMetadata({
          taskId: "issue-505",
          executionId: "exec-pr481-open",
          eventId: "evt-pr481-open",
          runId: null
        }),
        commits: commits.filter(commit => historicalRecords.some(record => record.commitSha === commit.sha))
      },
      {
        number: 513,
        createdAt: "2026-12-16T05:10:00Z",
        mergedAt: null,
        eventTracked: true,
        headSha: pr513Records[0].commitSha,
        body: renderEventMetadata({ taskId: "issue-516", executionId: "exec-pr513-open", eventId: "evt-pr513-open", runId: null }),
        commits: commits.filter(commit => pr513Records.some(record => record.commitSha === commit.sha))
      },
      {
        number: 524,
        createdAt: "2026-12-16T06:52:53Z",
        mergedAt: "2026-12-16T07:47:56Z",
        eventTracked: true,
        headSha: pr524HeadSha,
        body: renderLegacyEventMetadata({ taskId: pr524Event.taskId, executionId: pr524Event.executionId, eventId: pr524Event.eventId, occurredAt: pr524Event.occurredAt, runId: pr524Event.runId, recordedAt: pr524Event.recordedAt }),
        commits: [{
          sha: pr524HeadSha,
          committedAt: "2026-12-16T07:26:50Z",
          message: "Approve Digital reconciliation dialog visual baseline"
        }],
        mergeCommitSha: pr524MergeSha,
        mergeCommit: {
          sha: pr524MergeSha,
          committedAt: "2026-12-16T07:47:56Z",
          message: "feat: align Digital reconciliation row with cash denominations"
        }
      },
      {
        number: 688,
        createdAt: "2026-12-20T03:23:15Z",
        mergedAt: "2026-12-20T04:39:18Z",
        eventTracked: true,
        headSha: "0206ad93de5ba187cf0d50d805aaf2ffa129da8a50edefc64613734892109f49",
        body: renderEventMetadata({
          taskId: "issue-687",
          executionId: "exec-687-path-aware-post-ci-audit",
          eventId: "evt-687-open-pr",
          runId: null
        }),
        commits: [
                  {
                            "sha": "9e6541d97755fe5cfe7b484843d36de097f969bdc5a36ca300852c54f976e44b",
                            "committedAt": "2026-12-20T03:22:22Z",
                            "message": "fix: make post-CI required checks path-aware\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-shared-ui-path-matcher"
                  },
                  {
                            "sha": "2579b7d453abff19fea0cf53b1a0cb8ebc8d4ef7b8cf9f6244e765db644f6033",
                            "committedAt": "2026-12-20T03:22:30Z",
                            "message": "ci: gate post-CI audits on PR-relevant UI checks\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-workflow-path-aware-gate"
                  },
                  {
                            "sha": "caa2e4da753b33962bee7639991ae84675ddef65e45d02c2175ec2db442c9b0a",
                            "committedAt": "2026-12-20T03:22:33Z",
                            "message": "ci: gate post-CI audits on PR-relevant UI checks\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-workflow-path-aware-gate"
                  },
                  {
                            "sha": "2a3615fff70a5067e277378a59c61d0db75e3d34422a1fd94a99827c0f0c5af4",
                            "committedAt": "2026-12-20T03:22:50Z",
                            "message": "test: cover path-aware post-CI audit selection\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-path-aware-audit-tests"
                  },
                  {
                            "sha": "3ff73513db0aff5deca32768291f1fd235d2668d6a8c154ef9b7711910fc5502",
                            "committedAt": "2026-12-20T03:24:44Z",
                            "message": "ci: register path-aware audit gate regression tests\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-test-contract-registration"
                  },
                  {
                            "sha": "4175eb27a62a1f2bc670ef5cdb8680ad5fe562f89de11ca708e1cf9edff92fb9",
                            "committedAt": "2026-12-20T03:25:13Z",
                            "message": "test: enforce path-aware wiring in both post-CI workflows\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-workflow-gate-contract-test"
                  },
                  {
                            "sha": "dc6d1bce3edaa46938b46c6b65435e6a28c6855b3a6da7f6538ffb2d76cb78d1",
                            "committedAt": "2026-12-20T03:25:16Z",
                            "message": "ci: register post-CI audit workflow contracts\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-workflow-contract-registration"
                  },
                  {
                            "sha": "0741ad5628b74034cf132c61ddb5b7b2c82840f67bbccb077e5102b787b424f6",
                            "committedAt": "2026-12-20T04:25:04Z",
                            "message": "fix: match the exact UI-quality workflow paths\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-path-filter-parity"
                  },
                  {
                            "sha": "15fd9cbd0177f31605ac2190d47cd0d9d5faeb15d731e6910cb63b34f30406a5",
                            "committedAt": "2026-12-20T04:25:13Z",
                            "message": "test: model GitHub's associated PR identity in audit fixtures\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-associated-pr-fixtures"
                  },
                  {
                            "sha": "d1c0ed875833a944485509b60d67d545fb13ca71680794d934829a4c03cefb1e",
                            "committedAt": "2026-12-20T04:26:40Z",
                            "message": "test: retain PR association when simulating optional UI completion\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-optional-ui-run-fixture"
                  },
                  {
                            "sha": "5e98db1674bed56eaac7ad76d58f8584a130a33343aba8f1209861b7af268b42",
                            "committedAt": "2026-12-20T04:33:33Z",
                            "message": "fix: make task eligibility respect path-scoped UI checks\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-task-graph-path-aware-checks"
                  },
                  {
                            "sha": "8b1258da2003f64a3c52c5a108e3364d57424799e4b130b2e788fd7a3fc5a8ba",
                            "committedAt": "2026-12-20T04:33:58Z",
                            "message": "test: cover path-aware UI evidence in task eligibility\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-validator-ui-check-tests"
                  },
                  {
                            "sha": "5d38b863bf94e8d080ce55693bb027383b519628a2c2af4a3da8c042a66f104c",
                            "committedAt": "2026-12-20T04:34:01Z",
                            "message": "docs: make UI-quality merge evidence path-aware\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-merge-policy-path-aware"
                  },
                  {
                            "sha": "9de02b7d7b849ef3243055c90eeb298a28ba13f1f530b99560fcd67bc9e30bfc",
                            "committedAt": "2026-12-20T04:34:53Z",
                            "message": "fix: apply path-aware UI check requirements before auto-merge\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-auto-merge-path-gate"
                  },
                  {
                            "sha": "4d9925c5abebd54f05f4e160cca95c08b624939dfb588e5a39ebe114f89b8ac7",
                            "committedAt": "2026-12-20T04:35:09Z",
                            "message": "test: enforce path-aware UI requirements in auto-merge enrollment\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-auto-merge-gate-contract"
                  },
                  {
                            "sha": "0206ad93de5ba187cf0d50d805aaf2ffa129da8a50edefc64613734892109f49",
                            "committedAt": "2026-12-20T04:37:15Z",
                            "message": "test: reserve the UI fixture's changed path\n\nTask-ID: issue-687\nExecution-ID: exec-687-path-aware-post-ci-audit\nEvent-ID: evt-687-ui-test-write-set"
                  }
        ],
        mergeCommitSha: "1732981a1dcb4e0e9d5bca16a15726812e5405edd3738ba5bcef48ec6b4c752e",
        mergeCommit: {
          sha: "1732981a1dcb4e0e9d5bca16a15726812e5405edd3738ba5bcef48ec6b4c752e",
          committedAt: "2026-12-20T04:39:18Z",
          message: "fix: make post-CI audit gates path-aware"
        }
      },
      {
        number: 719,
        createdAt: "2026-12-20T11:43:40Z",
        mergedAt: "2026-12-20T11:53:14Z",
        eventTracked: true,
        headSha: "fa862f701e52fa565b8dea1e4d4868220365cdd6b9c584166ab52a6e12524bc1",
        body: renderEventMetadata({
          taskId: "issue-718",
          executionId: "exec-719-20261220-1",
          eventId: "evt-719-20261220-1",
          runId: null
        }),
        commits: [
                  {
                            "sha": "68d0450659b7a399600fc2a101e68c070b7f50a3427d8e99c68659476a1a444a",
                            "committedAt": "2026-12-20T11:38:42Z",
                            "message": "refactor: remove reservation gate from workspace execution"
                  },
                  {
                            "sha": "386d440f3560fd7e36bc605cf915c25c5768bf78d8b5aeae7df0f026f2ba8de6",
                            "committedAt": "2026-12-20T11:38:49Z",
                            "message": "fix: preserve task metadata parsing in workspace preflight"
                  },
                  {
                            "sha": "5ade1b2d98dd47574671f0db2eb8190438848c3f1f57c8bd6983fe1ae968529f",
                            "committedAt": "2026-12-20T11:39:50Z",
                            "message": "docs: describe PR-only workspace integration"
                  },
                  {
                            "sha": "f1a751f287bf33b67249c41b0e47ee4ff9addbca32250c73ccca5440b385dfb0",
                            "committedAt": "2026-12-20T11:39:53Z",
                            "message": "chore: remove retired reservation tooling from CI contract"
                  },
                  {
                            "sha": "db5a104c89935f56638b9a9aa0602a6b5ebb1f633a77b2f32c5312f7d93f1844",
                            "committedAt": "2026-12-20T11:39:55Z",
                            "message": "test: decouple workspace checkpoint tests from reservation contracts"
                  },
                  {
                            "sha": "1af83264b42d2cb371aeaa647314da8a4665a035310a2bbbcd23eebff9cc3a0a",
                            "committedAt": "2026-12-20T11:40:44Z",
                            "message": "refactor: validate workspace patches against DAG write sets"
                  },
                  {
                            "sha": "d6b9511a08cd3750d3dfdbeb744e809af0e2cce056add0166113fa5a95e8ee35",
                            "committedAt": "2026-12-20T11:40:48Z",
                            "message": "chore: remove obsolete lease probe task profile"
                  },
                  {
                            "sha": "9a3205be7a506c9d952b5c6cb8fb71ee44b990ea0324e9620757f4a9a58a0a2b",
                            "committedAt": "2026-12-20T11:40:54Z",
                            "message": "test: enforce DAG write-set boundaries for workspace patches"
                  },
                  {
                            "sha": "7a04ddc4c813c24a6926aff77b9d7d8be91039873490bc92ade3d42737333dcb",
                            "committedAt": "2026-12-20T11:40:59Z",
                            "message": "test: remove retired reservation contract imports"
                  },
                  {
                            "sha": "73ca50661811c095dd791b68b5b6598296d3f7c922be130fd3a569bfb3966795",
                            "committedAt": "2026-12-20T11:41:09Z",
                            "message": "test: assert PR-only workspace execution without reservations"
                  },
                  {
                            "sha": "22cb34414d75d0fe0f9712b76f7d8603d1bd743518a7d8d817431d1bb26d0e0a",
                            "committedAt": "2026-12-20T11:41:20Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "cccc748b97ca0f660e35eebe76b3ad63984951fd88e207fdbc59311cc1178bc4",
                            "committedAt": "2026-12-20T11:41:22Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "2ab445b97e93449ecf3a0239739ae48059a8a53c526447ddfbd03340f957bd3e",
                            "committedAt": "2026-12-20T11:41:24Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "4063afa15909b2f8ef13bb8e6a2746d89d7ff232972b87be887e60f12c37796c",
                            "committedAt": "2026-12-20T11:41:27Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "ba427be3907476fdadbe50bf8ea8caa858ca341a8e8ae6c3a51984ca861149d6",
                            "committedAt": "2026-12-20T11:41:29Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "f92100f2cc9200dc6e4b0a02e693ab646dda89022edf8c4dee4a4dc4f189748b",
                            "committedAt": "2026-12-20T11:41:32Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "42639fbd8cc6a26b25c5ec499d176aa0fd0d780c8437034406cd838ec210a510",
                            "committedAt": "2026-12-20T11:41:34Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "53313c8034571f1cc667c3754c0146accd4b04f5f92be25b52713d942bcd768f",
                            "committedAt": "2026-12-20T11:41:36Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "91361ab4f202d531f4c2e6ec24f287fc94295a50d3caa4eece9eaa4a17bc2c76",
                            "committedAt": "2026-12-20T11:41:39Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "6a0f6a5ef06bcaa86f6765e13d13ef6bb012ceeba5cf5c89b97b0fc4150ab64a",
                            "committedAt": "2026-12-20T11:41:41Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "32b13cabe8fa4f0edd1459eea9d5e96850db9b83756128b736d1e85b73c74456",
                            "committedAt": "2026-12-20T11:41:57Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "57ef60f900310521a8c285cf557be93310dc3eae85a8eb6f635aff9e6e546f83",
                            "committedAt": "2026-12-20T11:41:59Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "21b9124fabb5113757a73b2c47de29c60fd2e20734e224a259862db47ea0c97a",
                            "committedAt": "2026-12-20T11:42:01Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "1194948aeafff6311e149d4ad5bf7274c8a84b83b994ef6ba18cdd93756a8b6d",
                            "committedAt": "2026-12-20T11:42:04Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "494efc963d2daa824b894ea02b3795852133ab904a9d365fbf2014c59dc8170e",
                            "committedAt": "2026-12-20T11:42:06Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "ba68b435fa4d88bcbf0494047a8d2bd2218bac5c130e9808da650188f24b33fd",
                            "committedAt": "2026-12-20T11:42:09Z",
                            "message": "refactor: retire reservation and fencing infrastructure"
                  },
                  {
                            "sha": "4ac35dea0ae16cf11414981c40d067f32dd8bdc72251a6f4326aeb6450a9bae5",
                            "committedAt": "2026-12-20T11:42:13Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "0df57fd117ada0dca63a644838dd0c7d7eb74dfb3d238306a89bd1c8c4954538",
                            "committedAt": "2026-12-20T11:42:16Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "47a3dd1822ec2a3ee05c96181016a84df3ef6d526a43915d791439e0c44c3113",
                            "committedAt": "2026-12-20T11:42:18Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "c0c2072a619508ed5c2c4c25f33486975d3f771b772ddaaae8f423f810082a8c",
                            "committedAt": "2026-12-20T11:42:20Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "782f0ca41b4238d4bb184d171b837e560e8609f714c900ca9e24b1c4533a19f0",
                            "committedAt": "2026-12-20T11:42:23Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "20440ce38dd3ee1daf10d60ae7e19509d4751be472b4d3ac535f612776468b6d",
                            "committedAt": "2026-12-20T11:42:25Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "e61e6d750f1a3a30fff0512161015501e5c5cfb86f85ec2e6d218cd7ad5c4c46",
                            "committedAt": "2026-12-20T11:42:28Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "022c5fe054036c15bae7450fe07b3eb0b2b1d25cc1279bc34cb67c30f1273e81",
                            "committedAt": "2026-12-20T11:42:30Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "1ba0a7db54632edd828e96977c14ccde4312322ba6c0bde430c4267cd77786dc",
                            "committedAt": "2026-12-20T11:42:33Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "53eae677c43692e79f42304fe717cfa882f7015cb13d5001b1ee72ff240e0199",
                            "committedAt": "2026-12-20T11:42:37Z",
                            "message": "test: remove retired reservation architecture contracts"
                  },
                  {
                            "sha": "742e2b68418e889f8ea429ebdd79cc8a99f4eaa696f646c14109a49781d7a292",
                            "committedAt": "2026-12-20T11:44:51Z",
                            "message": "test: remove obsolete reservation identity test"
                  },
                  {
                            "sha": "7757b2a920d72bc23de93508f3e05a7a58b2395f086938cf4ff3108fd254f783",
                            "committedAt": "2026-12-20T11:44:58Z",
                            "message": "test: correct multiline workflow permission assertions"
                  },
                  {
                            "sha": "d75f69ea7f3eb0ed67aa57b36517acd5564415219767a65c65f128965bad74eb",
                            "committedAt": "2026-12-20T11:45:01Z",
                            "message": "docs: clarify source-native commit timestamp authority"
                  },
                  {
                            "sha": "2414c6f47d35be0036be57491f27708315b1b1a47c89b889aa45b76b04aceb6e",
                            "committedAt": "2026-12-20T11:46:16Z",
                            "message": "docs: state native commit timestamp source explicitly"
                  },
                  {
                            "sha": "fa862f701e52fa565b8dea1e4d4868220365cdd6b9c584166ab52a6e12524bc1",
                            "committedAt": "2026-12-20T11:47:48Z",
                            "message": "test: align workspace integration assertions with PR-only model"
                  }
        ],
        mergeCommitSha: "1a7bcfa5d9ece76a5604350fc4f03fa8711cbb3b9ac9c8dc3460dd2bba826806",
        mergeCommit: {
          sha: "1a7bcfa5d9ece76a5604350fc4f03fa8711cbb3b9ac9c8dc3460dd2bba826806",
          committedAt: "2026-12-20T11:53:14Z",
          message: "refactor: retire reservations and fencing; use PR integration"
        }
      },
      {
        number: 721,
        createdAt: "2026-12-20T11:56:56Z",
        mergedAt: "2026-12-20T12:36:14Z",
        eventTracked: true,
        headSha: "d4d41dabb503966ed5c1fa4cc201408a038309620cf3209eab2dd4f28cb78f0d",
        body: renderEventMetadata({
          taskId: "issue-720",
          executionId: "exec-721-pr719-remediation-pr-open",
          eventId: "evt-721-pr719-remediation-pr-open",
          runId: null
        }),
        commits: [
          { sha: "12f1211bea3181196d7b24013102e93324a625ab52104ecae5a3adf26f4ff3a1", committedAt: "2026-12-20T11:56:37Z", message: "fix: allow exact PR 719 merge-trailer remediation" },
          { sha: "c68191a416fbc187da822b58bace5398d94c11fb0577f755ea477fcf73f96496", committedAt: "2026-12-20T11:56:40Z", message: "docs: record exact PR 719 merge commit remediation" },
          { sha: "3b1cbc575c78a9f8ec190ff2dd0a7ebc0c22dd0e377b7458b90e2ae44a6bf08c", committedAt: "2026-12-20T11:56:43Z", message: "docs: document exact PR 719 merge remediation" },
          { sha: "34acaaec2b70e17e54cca99eb787d252f07afb4ae1119a2e6a71c45532154c96", committedAt: "2026-12-20T11:56:45Z", message: "test: cover exact PR 719 merge-trailer remediation" },
          { sha: "05194d8dd51dd86350ab8bd47b5dfa202b242cb8acb9e50e17960d059f4d56b1", committedAt: "2026-12-20T11:58:26Z", message: "test: retain complete PR 719 source commit inventory" },
          { sha: "d4d41dabb503966ed5c1fa4cc201408a038309620cf3209eab2dd4f28cb78f0d", committedAt: "2026-12-20T12:22:31Z", message: "test: reject broadened PR 719 provenance remediation" }
        ],
        mergeCommitSha: "8ed9de41487210e6e19de8bb17154609324106cbe116cb2229bc84cb6edf7a0e",
        mergeCommit: {
          sha: "8ed9de41487210e6e19de8bb17154609324106cbe116cb2229bc84cb6edf7a0e",
          committedAt: "2026-12-20T12:36:14Z",
          message: "fix: remediate PR 719 merge commit provenance (#721)"
        }
      },
      {
        number: 702,
        createdAt: "2026-12-20T05:39:46Z",
        mergedAt: "2026-12-20T06:38:48Z",
        eventTracked: true,
        headSha: "06cfac4941e2f84a825f92c1aaa8b42b9798a19391522b66fb64c6dc094e2375",
        body: renderEventMetadata({
          taskId: "issue-504",
          executionId: "exec-504-pages-checkout-sha-ref",
          eventId: "evt-pr-701-open",
          runId: null
        }),
        commits: [
          {
            sha: "7a4f15820c246fede5e9991aeb15de7582863cb2bbe2816e3176c875cd45ab92",
            committedAt: "2026-12-20T05:39:38Z",
            message: "fix: checkout branch before detaching exact Pages commit\n\nTask-Id: issue-504\nExecution-Id: exec-504-pages-checkout-sha-ref\nEvent-Id: evt-504-checkout-ref-fix"
          },
          {
            sha: "6da867a80af0a85454f6c512ba68daac30ddf6fe7970a07e410c39bf6434d35e",
            committedAt: "2026-12-20T05:41:36Z",
            message: "test: enforce exact-SHA checkout after branch fetch"
          },
          {
            sha: "70fa725e9a0bca855e47be21818c6f773580887abe7b71145c3b873a5600d86a",
            committedAt: "2026-12-20T05:41:47Z",
            message: "test: correct exact-SHA checkout assertion patterns"
          },
          {
            sha: "06cfac4941e2f84a825f92c1aaa8b42b9798a19391522b66fb64c6dc094e2375",
            committedAt: "2026-12-20T05:54:54Z",
            message: "test(pages): count checkout directives without regular expressions"
          }
        ],
        mergeCommitSha: "2cd37f5762affcc941ae86a81cba5d5aff8464b1d3741c5b2284383381d274fd",
        mergeCommit: {
          sha: "2cd37f5762affcc941ae86a81cba5d5aff8464b1d3741c5b2284383381d274fd",
          committedAt: "2026-12-20T06:38:47Z",
          message: "fix: checkout Pages source by branch before exact SHA (#702)"
        }
      }
    ]
  };
}

test("accepts legacy merge-only remediation manifests without source-commit fields", () => {
  const legacy = clone(manifest);
  delete legacy.sourceCommitRemediationCutoffAt;
  delete legacy.sourceCommitRemediations;
  delete legacy.pr513SourceCommitRemediationCutoffAt;
  delete legacy.pr513SourceCommitRemediations;
  const result = parse(legacy);
  assert.deepEqual(result.errors, []);
  assert.equal(result.parsed.size, 0);
});

test("accepts the two exact PR #481 records and the separately bounded PR #513 record", () => {
  const result = parse(manifest);
  assert.deepEqual(result.errors, []);
  assert.equal(result.parsed.size, 3);
  assert.equal(result.parsed.get("513:" + pr513Records[0].commitSha).correctedEventMetadata.occurredAt, "2026-12-16T05:11:48Z");
  assert.equal(result.parsed.get("481:" + records[0].commitSha).correctedEventMetadata.occurredAt, records[0].sourceCommittedAt);
  assert.equal(result.parsed.get("481:" + records[1].commitSha).correctedEventMetadata.occurredAt, records[1].sourceCommittedAt);
});

test("applies corrected metadata while preserving immutable commit event identity", () => {
  for (const record of records) {
    const errors = [];
    const seen = new Map();
    const metadata = validateCommitMetadata(
      commitFor(record),
      "PR #481 commit " + record.commitSha,
      seen,
      errors,
      false,
      null,
      "PR #481",
      record
    );
    assert.deepEqual(errors, []);
    assert.equal(metadata.occurredAt, record.sourceCommittedAt);
    assert.equal(metadata.taskId, record.originalEventMetadata.taskId);
    assert.equal(metadata.executionId, record.originalEventMetadata.executionId);
    assert.equal(metadata.eventId, record.originalEventMetadata.eventId);
  }
});

test("post-migration remediation manifest pins exact PR/SHA records without timestamps", () => {
  const expected = [
    [501, "899fd4fd4f6a295c511f0ff2a0f478080f91c295c70b24689d0681d2f35e1b11"],
    [648, "f3510aafaa53e333167adddbbf949305e9fce2c3d7d4325559c362e4a4a3b973"],
    [649, "881e86421938ab02d0a4bedf7b5cbc4c926a36b8efd259f2365236bbab5c88e2"],
    [650, "ea6f4d6cd35d4fc82b0dfa95f3ddafddd3b2b97cdbc439afe8cef92a3228c9ec"],
    [652, "d93369eebc0d9168409318dbcd445bc2f6b87c7d5b26b23c4dead365438300a3"],
    [661, "8aaf9a10e263ec373e047cafa69ec9e5ed52a59403287157577f19ee755f9a06"],
    [655, "9b17448a4e7cb72547efa98ac5f82b8868aee9ba1912a12c84af92108222253b"],
    [683, "6f466ec21ebe75e1b5e28ccf0a4b8c33b92e9deb045dc93578998df772a1deaf"],
    [684, "f287a8a7c686741f70fc6c99da2ebefabcb60d15e340de344dd273334b8d8617"],
    [688, "1732981a1dcb4e0e9d5bca16a15726812e5405edd3738ba5bcef48ec6b4c752e"],
    [702, "2cd37f5762affcc941ae86a81cba5d5aff8464b1d3741c5b2284383381d274fd"],
    [738, "23b59ca908eef2cfa521af4aa7dd46e7209c1d7ce5b1a84a0f79c1b38ff7c12b"],
    [761, "2ace0f14e9cbf70a32956db433a86cfc7226dd078fd642761281cb0df4e639b0"],
    [782, "21b5a7a5e223a43d92608eefdcdd1100ee00d8ed789589c3a420a6109c880437"],
    [784, "38b4f685bc8e4ce332db760fc36834b17e1ad098c531abaad71edecf1ffcbb0c"],
    [788, "47804834cf4897342eb7f495e57e2b6d3ccb710f89c2e1831ed6a4961011cafe"],
    [791, "776139a987e8e424ace9447ac5c4e3f05a65950950504db4130bcccd31f3e409"],
    [793, "f066c8f0868909c741a93e25bb89a96ddd7bb42b998d5820b523bc37d65aa80f"],
    [796, "52cd1616939ad13c64a8f34e0f3b4aa0a83152254d7b561b06922dbcd2852900"],
    [797, "d95843e3deb2898ebad192847aeb9e6e20b927b0eb06b95250e1c43fb9c177c1"],
    [799, "3e87b85e4732ff6efdf4344f064e26456193870ca47803efd01926a9b3865543"],
    [801, "4032c388674b91bb60a1f7e7473295a2d0ef06a05672bc4b5e76d8206f1ee668"]
  ];
  for (const [pullRequest, mergeCommitSha] of expected) {
    const record = manifest.postMigrationRemediations.find(item => item.pullRequest === pullRequest);
    assert.ok(record, "PR #" + pullRequest);
    assert.equal(record.mergeCommitSha, mergeCommitSha);
    assert.equal(record.eventMetadata.schemaVersion, 3);
    assert.equal(Object.hasOwn(record.eventMetadata, "occurredAt"), false);
    assert.equal(record.eventMetadata.runId, null);
  }
  assert.equal(manifest.postMigrationRemediations.length, 27);
});

test("recent PR #797, #799, and #801 remediations preserve exact source event identities", () => {
  const expected = [
    [797, "issue-795", "exec-795-inline-partition-goals", "evt-pr-797-opened-20261222"],
    [799, "issue-798", "exec-798-post-m11-event-provenance", "evt-pr-799-opened-20261222"],
    [801, "issue-800", "exec-800-event-remediation-test-count", "evt-pr-801-opened-20261222"]
  ];
  for (const [pullRequest, taskId, executionId, eventId] of expected) {
    const record = manifest.postMigrationRemediations.find(item => item.pullRequest === pullRequest);
    assert.ok(record, "PR #" + pullRequest);
    assert.equal(record.eventMetadata.taskId, taskId);
    assert.equal(record.eventMetadata.executionId, executionId);
    assert.equal(record.eventMetadata.eventId, eventId);
    assert.equal(record.eventMetadata.runId, null);
    assert.equal(Object.hasOwn(record.eventMetadata, "occurredAt"), false);
  }
});

test("full snapshot applies exact remediations for PRs #797, #799, and #801", () => {
  const value = snapshot();
  const fixtures = [
    { number: 797, sha: "d95843e3deb2898ebad192847aeb9e6e20b927b0eb06b95250e1c43fb9c177c1", taskId: "issue-795", executionId: "exec-795-inline-partition-goals", eventId: "evt-pr-797-opened-20261222", createdAt: "2026-12-22T06:04:37Z", committedAt: "2026-12-22T06:05:00Z", mergedAt: "2026-12-22T06:20:00Z" },
    { number: 799, sha: "3e87b85e4732ff6efdf4344f064e26456193870ca47803efd01926a9b3865543", taskId: "issue-798", executionId: "exec-798-post-m11-event-provenance", eventId: "evt-pr-799-opened-20261222", createdAt: "2026-12-22T06:24:27Z", committedAt: "2026-12-22T06:25:00Z", mergedAt: "2026-12-22T06:30:00Z" },
    { number: 801, sha: "4032c388674b91bb60a1f7e7473295a2d0ef06a05672bc4b5e76d8206f1ee668", taskId: "issue-800", executionId: "exec-800-event-remediation-test-count", eventId: "evt-pr-801-opened-20261222", createdAt: "2026-12-22T06:31:17Z", committedAt: "2026-12-22T06:32:00Z", mergedAt: "2026-12-22T06:40:00Z" }
  ];
  for (const fixture of fixtures) {
    const headSha = fixture.number.toString(16).padStart(64, "d");
    const event = { taskId: fixture.taskId, executionId: fixture.executionId, eventId: fixture.eventId, occurredAt: fixture.createdAt, runId: null };
    value.pullRequests.push({
      number: fixture.number,
      createdAt: fixture.createdAt,
      mergedAt: fixture.mergedAt,
      eventTracked: true,
      headSha,
      body: renderLegacyEventMetadata(event),
      commits: [{ sha: headSha, committedAt: fixture.committedAt, message: "synthetic source commit" }],
      mergeCommitSha: fixture.sha,
      mergeCommit: { sha: fixture.sha, committedAt: fixture.mergedAt, message: "Squash merge without event trailers (#" + fixture.number + ")" }
    });
  }
  const result = validateAgentEventSnapshot(value, manifest);
  assert.equal(result.ok, true, result.errors.join("\\n"));
  assert.equal(result.remediationsApplied, 8);
});

test("PR #702 immutable merge SHA is bound to its exact timestamp-free source event", () => {
  const record = manifest.postMigrationRemediations.find(item => item.pullRequest === 702);
  assert.ok(record);
  assert.equal(record.mergeCommitSha, "2cd37f5762affcc941ae86a81cba5d5aff8464b1d3741c5b2284383381d274fd");
  assert.equal(record.source, "pull-request-event-record");
  assert.deepEqual(record.eventMetadata, {
    schemaVersion: 3,
    taskId: "issue-504",
    executionId: "exec-504-pages-checkout-sha-ref",
    eventId: "evt-pr-701-open",
    runId: null
  });
  assert.equal(Object.hasOwn(record.eventMetadata, "occurredAt"), false);
});

test("PR #738 immutable merge SHA is bound to its exact timestamp-free source event", () => {
  const record = manifest.postMigrationRemediations.find(item => item.pullRequest === 738);
  assert.ok(record);
  assert.equal(record.mergeCommitSha, "23b59ca908eef2cfa521af4aa7dd46e7209c1d7ce5b1a84a0f79c1b38ff7c12b");
  assert.equal(record.source, "pull-request-event-record");
  assert.deepEqual(record.eventMetadata, {
    schemaVersion: 3,
    taskId: "issue-180",
    executionId: "exec-180-home-navigation-20261221",
    eventId: "evt-180-home-navigation-20261221",
    runId: null
  });
  assert.equal(Object.hasOwn(record.eventMetadata, "occurredAt"), false);
});

test("PR #688 immutable merge SHA is bound to its exact timestamp-free source event", () => {
  const record = manifest.postMigrationRemediations.find(item => item.pullRequest === 688);
  assert.ok(record);
  assert.equal(record.mergeCommitSha, "1732981a1dcb4e0e9d5bca16a15726812e5405edd3738ba5bcef48ec6b4c752e");
  assert.equal(record.source, "pull-request-event-record");
  assert.deepEqual(record.eventMetadata, {
    schemaVersion: 3,
    taskId: "issue-687",
    executionId: "exec-687-path-aware-post-ci-audit",
    eventId: "evt-687-open-pr",
    runId: null
  });
  assert.equal(Object.hasOwn(record.eventMetadata, "occurredAt"), false);
});

test("PR #761 immutable E-21 snapshot merge SHA is bound to its exact timestamp-free source event", () => {
  const record = manifest.postMigrationRemediations.find(item => item.pullRequest === 761);
  assert.ok(record);
  assert.equal(record.mergeCommitSha, "2ace0f14e9cbf70a32956db433a86cfc7226dd078fd642761281cb0df4e639b0");
  assert.equal(record.source, "pull-request-event-record");
  assert.deepEqual(record.eventMetadata, {
    schemaVersion: 3,
    taskId: "issue-574",
    executionId: "exec-core-rules-sync-50756898516-attempt-1",
    eventId: "evt-core-rules-sync-afthen-wallet-money-tracker-3a52e9e1afe7",
    runId: null,
    runCorrelation: { repository: "Afthen/core-rules", runId: "50756898516" }
  });
  assert.equal(Object.hasOwn(record.eventMetadata, "occurredAt"), false);

  const sample = snapshot();
  sample.pullRequests.push({
    number: 761,
    createdAt: "2026-12-21T08:07:33Z",
    mergedAt: "2026-12-21T08:15:27Z",
    eventTracked: true,
    headSha: "524433981e26a64ecc39700a267752dc4b053b387ac5a0fba3f82d8b7a21a9fe",
    body: renderEventMetadata({
      schemaVersion: 3,
      taskId: "issue-574",
      executionId: "exec-core-rules-sync-50756898516-attempt-1",
      eventId: "evt-core-rules-sync-afthen-wallet-money-tracker-3a52e9e1afe7",
      runId: null,
      runCorrelation: { repository: "Afthen/core-rules", runId: "50756898516" }
    }),
    commits: [{
      sha: "524433981e26a64ecc39700a267752dc4b053b387ac5a0fba3f82d8b7a21a9fe",
      committedAt: "2026-12-21T08:07:29Z",
      message: "chore: sync CORE_RULES.md (3a52e9e1afe7d2ace596890d512d7433caf315f3725be6140de4205021cc4cbf)"
    }],
    mergeCommitSha: "2ace0f14e9cbf70a32956db433a86cfc7226dd078fd642761281cb0df4e639b0",
    mergeCommit: {
      sha: "2ace0f14e9cbf70a32956db433a86cfc7226dd078fd642761281cb0df4e639b0",
      committedAt: "2026-12-21T08:15:26Z",
      message: "Sync canonical CORE_RULES.md (E-21)\n\nSynchronize the exact canonical CORE_RULES.md snapshot from core-rules@3a52e9e1afe7d2ace596890d512d7433caf315f3725be6140de4205021cc4cbf."
    }
  });
  const result = validateAgentEventSnapshot(sample, manifest);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.remediationsApplied, 6);
});

test("PR #757 immutable drawer merge SHA is bound to its exact timestamp-free source event", () => {
  const record = manifest.postMigrationRemediations.find(item => item.pullRequest === 757);
  assert.ok(record);
  assert.equal(record.mergeCommitSha, "4f41379224de4dae1ff9bd9ef53074f306c3089c64664a538e78761206777526");
  assert.equal(record.source, "pull-request-event-record");
  assert.deepEqual(record.eventMetadata, {
    schemaVersion: 3,
    taskId: "issue-759",
    executionId: "exec-wallet-drawer-20261221",
    eventId: "evt-wallet-pr-757-created",
    runId: null
  });
  assert.equal(Object.hasOwn(record.eventMetadata, "occurredAt"), false);

  const sample = snapshot();
  sample.pullRequests.push({
    number: 757,
    createdAt: "2026-12-21T08:07:15Z",
    mergedAt: "2026-12-21T09:00:00Z",
    eventTracked: true,
    headSha: "9c0454f30d35db0c8852e856f0d6c4bf7ad3cd88ae4f83b184256bbcd71c749c",
    body: renderEventMetadata({
      schemaVersion: 3,
      taskId: "issue-759",
      executionId: "exec-wallet-drawer-20261221",
      eventId: "evt-wallet-pr-757-created",
      runId: null
    }),
    commits: [{
      sha: "2a553decd19937b64c54419cb2445947d99d1048cff8452cf1d3fe8548381b30",
      committedAt: "2026-12-21T07:09:42Z",
      message: "feat: replace edge navigation with finger-tracked Transactions drawer"
    }, {
      sha: "9c0454f30d35db0c8852e856f0d6c4bf7ad3cd88ae4f83b184256bbcd71c749c",
      committedAt: "2026-12-21T08:24:29Z",
      message: "test(ui): approve reviewed Transactions drawer screenshots"
    }],
    mergeCommitSha: "4f41379224de4dae1ff9bd9ef53074f306c3089c64664a538e78761206777526",
    mergeCommit: {
      sha: "4f41379224de4dae1ff9bd9ef53074f306c3089c64664a538e78761206777526",
      committedAt: "2026-12-21T09:00:00Z",
      message: "Replace edge navigation with finger-tracked Transactions drawer (#757)"
    }
  });
  const result = validateAgentEventSnapshot(sample, manifest);
  assert.equal(result.ok, true, result.errors.join("\\n"));
  assert.equal(result.remediationsApplied, 6);
});

test("real snapshot applies exact post-migration remediations to known immutable merge commits", () => {
  const result = validateAgentEventSnapshot(snapshot(), manifest);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.sourceCommitRemediationsApplied, 3);
  assert.equal(result.remediationsApplied, 5);
});
 
test("PR #524 same-PR source and merge commits may mirror the exact event identity", () => {
  const result = validateAgentEventSnapshot(snapshot(), manifest);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.remediationsApplied, 5);
  const changedSha = clone(manifest);
  changedSha.remediations.find(record => record.pullRequest === 524).mergeCommitSha = "e".repeat(64);
  const wrongSha = validateAgentEventSnapshot(snapshot(), changedSha);
  assert.equal(wrongSha.ok, false);
  assert.ok(wrongSha.errors.some(error => error.includes("not allowlisted")));
  const changedEvent = clone(manifest);
  changedEvent.remediations.find(record => record.pullRequest === 524).eventMetadata.eventId = "evt-forged";
  const wrongEvent = validateAgentEventSnapshot(snapshot(), changedEvent);
  assert.equal(wrongEvent.ok, false);
  assert.ok(wrongEvent.errors.some(error => error.includes("does not exactly match")));
});


test("rejects wrong PR, wrong SHA, wildcard SHA, and altered source-native timestamp", () => {
  for (const mutate of [
    record => { record.pullRequest = 480; },
    record => { record.commitSha = "f".repeat(64); },
    record => { record.commitSha = "*"; },
    record => { record.sourceCommittedAt = "2026-12-16T02:00:35Z"; }
  ]) {
    const changed = clone(manifest);
    mutate(changed.sourceCommitRemediations[0]);
    assert.ok(parse(changed).errors.length > 0);
  }
});

test("rejects altered task, execution, event, run, or recorded-at identity", () => {
  for (const field of ["taskId", "executionId", "eventId", "runId", "recordedAt"]) {
    const changed = clone(manifest);
    changed.sourceCommitRemediations[0].correctedEventMetadata[field] =
      field === "runId" || field === "recordedAt" ? "altered-value" : "altered-" + field;
    assert.ok(parse(changed).errors.length > 0, field);
  }
});

test("rejects a post-cutoff source timestamp and a duplicate exact-SHA record", () => {
  const postCutoff = clone(manifest);
  postCutoff.sourceCommitRemediations[0].sourceCommittedAt = "2026-12-16T02:00:38Z";
  assert.ok(parse(postCutoff).errors.length > 0);
  const duplicate = clone(manifest);
  duplicate.sourceCommitRemediations.push(clone(duplicate.sourceCommitRemediations[0]));
  assert.ok(parse(duplicate).errors.some(error => error.includes("duplicates")));
});

test("rejects an original metadata record that differs from immutable commit trailers", () => {
  const record = clone(records[0]);
  record.originalEventMetadata.taskId = "issue-999";
  const errors = [];
  validateCommitMetadata(commitFor(records[0]), "PR #481 commit", new Map(), errors, false, null, "PR #481", record);
  assert.ok(errors.some(error => error.includes("original metadata does not exactly match")));
});

test("rejects unreferenced source-commit remediation records", () => {
  const result = validateAgentEventSnapshot(snapshot([]), manifest);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.includes("source-commit remediation was not applied")));
});


test("PR 513 remediation is restricted to its exact SHA, native timestamp, and separate cutoff", () => {
  for (const mutate of [
    value => { value.pr513SourceCommitRemediations[0].pullRequest = 512; },
    value => { value.pr513SourceCommitRemediations[0].commitSha = "a".repeat(64); },
    value => { value.pr513SourceCommitRemediations[0].sourceCommittedAt = "2026-12-16T05:11:49Z"; },
    value => { value.pr513SourceCommitRemediations[0].correctedEventMetadata.eventId = "evt-forged"; },
    value => { value.pr513SourceCommitRemediations.push(clone(value.pr513SourceCommitRemediations[0])); },
    value => { value.pr513SourceCommitRemediationCutoffAt = "2026-12-16T05:11:49Z"; },
    value => { value.pr513SourceCommitRemediations[0].unexpected = true; }
  ]) {
    const changed = clone(manifest);
    mutate(changed);
    assert.ok(parse(changed).errors.length > 0);
  }
});

test("applies PR 513 corrected metadata without changing immutable commit identity", () => {
  const record = pr513Records[0];
  const errors = [];
  const metadata = validateCommitMetadata(commitFor(record), "PR #513 commit " + record.commitSha, new Map(), errors, false, null, "PR #513", record);
  assert.deepEqual(errors, []);
  assert.equal(metadata.occurredAt, "2026-12-16T05:11:48Z");
  assert.equal(metadata.taskId, "issue-511");
  assert.equal(metadata.executionId, "exec-511-strict-movement-input-validation");
  assert.equal(metadata.eventId, "evt-511-fixture-correction");
  assert.equal(metadata.runId, null);
});

test("PR #719 immutable merge SHA is bound to its exact timestamp-free source event",()=>{
 const record=manifest.postMigrationRemediations.find(item=>item.pullRequest===719);
 assert.ok(record);
 assert.equal(record.mergeCommitSha,"1a7bcfa5d9ece76a5604350fc4f03fa8711cbb3b9ac9c8dc3460dd2bba826806");
 assert.equal(record.source,"pull-request-event-record");
 assert.deepEqual(record.eventMetadata,{schemaVersion:3,taskId:"issue-718",executionId:"exec-719-20261220-1",eventId:"evt-719-20261220-1",runId:null});
 assert.equal(Object.hasOwn(record.eventMetadata,"occurredAt"),false);
});



test("PR #721 immutable merge SHA is bound to its exact timestamp-free source event", () => {
  const record = manifest.postMigrationRemediations.find(item => item.pullRequest === 721);
  assert.ok(record);
  assert.equal(record.mergeCommitSha, "8ed9de41487210e6e19de8bb17154609324106cbe116cb2229bc84cb6edf7a0e");
  assert.equal(record.source, "pull-request-event-record");
  assert.deepEqual(record.eventMetadata, {
    schemaVersion: 3,
    taskId: "issue-720",
    executionId: "exec-721-pr719-remediation-pr-open",
    eventId: "evt-721-pr719-remediation-pr-open",
    runId: null
  });
  assert.equal(Object.hasOwn(record.eventMetadata, "occurredAt"), false);
  const result = validateAgentEventSnapshot(snapshot(), manifest);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.remediationsApplied, 5);
});

test("PR #721 remediation rejects a different PR, merge SHA, or source event identity", () => {
  const wrongPr = clone(manifest);
  wrongPr.postMigrationRemediations.find(record => record.pullRequest === 721).pullRequest = 720;
  const wrongPrResult = validateAgentEventSnapshot(snapshot(), wrongPr);
  assert.equal(wrongPrResult.ok, false);
  assert.ok(wrongPrResult.errors.some(error => error.includes("not allowlisted")));

  const wrongSha = clone(manifest);
  wrongSha.postMigrationRemediations.find(record => record.pullRequest === 721).mergeCommitSha = "e".repeat(64);
  const wrongShaResult = validateAgentEventSnapshot(snapshot(), wrongSha);
  assert.equal(wrongShaResult.ok, false);
  assert.ok(wrongShaResult.errors.some(error => error.includes("not allowlisted")));

  const wrongEvent = clone(manifest);
  wrongEvent.postMigrationRemediations.find(record => record.pullRequest === 721).eventMetadata.eventId = "evt-forged";
  const wrongEventResult = validateAgentEventSnapshot(snapshot(), wrongEvent);
  assert.equal(wrongEventResult.ok, false);
  assert.ok(wrongEventResult.errors.some(error => error.includes("does not exactly match")));
});

test("PR #719 remediation rejects a different PR, merge SHA, or source event identity", () => {
  const wrongPr = clone(manifest);
  wrongPr.postMigrationRemediations.find(record => record.pullRequest === 719).pullRequest = 718;
  const wrongPrResult = validateAgentEventSnapshot(snapshot(), wrongPr);
  assert.equal(wrongPrResult.ok, false);
  assert.ok(wrongPrResult.errors.some(error => error.includes("not allowlisted")));

  const wrongSha = clone(manifest);
  wrongSha.postMigrationRemediations.find(record => record.pullRequest === 719).mergeCommitSha = "e".repeat(64);
  const wrongShaResult = validateAgentEventSnapshot(snapshot(), wrongSha);
  assert.equal(wrongShaResult.ok, false);
  assert.ok(wrongShaResult.errors.some(error => error.includes("not allowlisted")));

  const wrongEvent = clone(manifest);
  wrongEvent.postMigrationRemediations.find(record => record.pullRequest === 719).eventMetadata.eventId = "evt-forged";
  const wrongEventResult = validateAgentEventSnapshot(snapshot(), wrongEvent);
  assert.equal(wrongEventResult.ok, false);
  assert.ok(wrongEventResult.errors.some(error => error.includes("does not exactly match")));
});


test("accepts an exact PR event envelope mirrored in a native squash commit message without trailers", () => {
  const value = snapshot();
  const event = {
    taskId: "issue-802",
    executionId: "exec-802-goal-prevalidation",
    eventId: "evt-pr-803-opened-20261222",
    occurredAt: "2026-12-22T06:36:11Z",
    runId: null
  };
  const body = renderLegacyEventMetadata(event);
  const mergeSha = "c".repeat(64);
  value.pullRequests.push({
    number: 803,
    createdAt: event.occurredAt,
    mergedAt: "2026-12-22T06:56:00Z",
    eventTracked: true,
    headSha: "d".repeat(64),
    body,
    commits: [{ sha: "d".repeat(64), committedAt: "2026-12-22T06:40:00Z", message: "synthetic source commit" }],
    mergeCommitSha: mergeSha,
    mergeCommit: {
      sha: mergeSha,
      committedAt: "2026-12-22T06:56:00Z",
      message: "[Product] Validate goal settings before creating partitions (#803)\n\n" + body
    }
  });
  const result = validateAgentEventSnapshot(value, manifest);
  assert.deepEqual(result.errors, []);
});

test("rejects a squash commit event envelope that does not mirror its PR event identity", () => {
  const value = snapshot();
  const event = {
    taskId: "issue-802",
    executionId: "exec-802-goal-prevalidation",
    eventId: "evt-pr-803-opened-20261222",
    occurredAt: "2026-12-22T06:36:11Z",
    runId: null
  };
  const body = renderLegacyEventMetadata(event);
  const wrongCommitEvent = renderLegacyEventMetadata({ ...event, taskId: "issue-999", eventId: "evt-wrong-event" });
  const mergeSha = "e".repeat(64);
  value.pullRequests.push({
    number: 803,
    createdAt: event.occurredAt,
    mergedAt: "2026-12-22T06:56:00Z",
    eventTracked: true,
    headSha: "f".repeat(64),
    body,
    commits: [{ sha: "f".repeat(64), committedAt: "2026-12-22T06:40:00Z", message: "synthetic source commit" }],
    mergeCommitSha: mergeSha,
    mergeCommit: {
      sha: mergeSha,
      committedAt: "2026-12-22T06:56:00Z",
      message: "[Product] Validate goal settings before creating partitions (#803)\n\n" + wrongCommitEvent
    }
  });
  const result = validateAgentEventSnapshot(value, manifest);
  assert.ok(result.errors.some(error => error.includes("does not exactly mirror")));
});


test("rejects a native squash commit with neither trailers nor an embedded PR event envelope", () => {
  const value = snapshot();
  const event = {
    taskId: "issue-802",
    executionId: "exec-802-goal-prevalidation",
    eventId: "evt-pr-803-opened-20261222",
    occurredAt: "2026-12-22T06:36:11Z",
    runId: null
  };
  const mergeSha = "1".repeat(64);
  value.pullRequests.push({
    number: 803,
    createdAt: event.occurredAt,
    mergedAt: "2026-12-22T06:56:00Z",
    eventTracked: true,
    headSha: "2".repeat(64),
    body: renderLegacyEventMetadata(event),
    commits: [{ sha: "2".repeat(64), committedAt: "2026-12-22T06:40:00Z", message: "synthetic source commit" }],
    mergeCommitSha: mergeSha,
    mergeCommit: {
      sha: mergeSha,
      committedAt: "2026-12-22T06:56:00Z",
      message: "Merge without an event envelope"
    }
  });
  const result = validateAgentEventSnapshot(value, manifest);
  assert.ok(result.errors.some(error => error.includes("missing required task/execution/event commit trailers or an exact embedded PR event envelope")));
});

test("keeps exact historical remediation when a merge message has only ancillary trailers", () => {
  const value = snapshot();
  const pr = value.pullRequests.find(item => item.number === 524);
  pr.mergeCommit.message += "\n\nOccurred-At: 2026-12-16T06:52:53Z";
  const result = validateAgentEventSnapshot(value, manifest);
  assert.equal(result.errors.some(error => error.includes("PR #524 merge commit")), false);
});

test("accepts an exact embedded mirror when the squash message has only ancillary trailers", () => {
  const event = {
    taskId: "issue-802",
    executionId: "exec-802-goal-prevalidation",
    eventId: "evt-pr-803-opened-20261222",
    occurredAt: "2026-12-22T06:36:11Z",
    runId: null
  };
  const mergeSha = "5".repeat(64);
  const commit = {
    sha: mergeSha,
    committedAt: "2026-12-22T06:56:00Z",
    message: "Merge with mirrored PR body\n\n" + renderLegacyEventMetadata(event) + "\n\nOccurred-At: " + event.occurredAt
  };
  const errors = [];
  const seen = new Map([[event.eventId, { source: "PR #803", metadata: event }]]);
  const metadata = validateCommitMetadata(commit, "PR #803 merge commit " + mergeSha, seen, errors, true, "PR #803", "PR #803", null, event);
  assert.deepEqual(errors, []);
  assert.equal(metadata.eventId, event.eventId);
});

test("rejects partial identity trailers instead of falling back to an embedded envelope", () => {
  const event = {
    taskId: "issue-802",
    executionId: "exec-802-goal-prevalidation",
    eventId: "evt-pr-803-opened-20261222",
    occurredAt: "2026-12-22T06:36:11Z",
    runId: null
  };
  const mergeSha = "6".repeat(64);
  const commit = {
    sha: mergeSha,
    committedAt: "2026-12-22T06:56:00Z",
    message: "Merge with partial identity trailers\n\n" + renderLegacyEventMetadata(event) + "\n\nTask-Id: " + event.taskId
  };
  const errors = [];
  const seen = new Map([[event.eventId, { source: "PR #803", metadata: event }]]);
  const metadata = validateCommitMetadata(commit, "PR #803 merge commit " + mergeSha, seen, errors, true, "PR #803", "PR #803", null, event);
  assert.equal(metadata, null);
  assert.ok(errors.some(error => error.includes("incomplete commit trailers; missing Execution-Id, Event-Id")));
});

test("explicit commit trailers take precedence over a mismatched embedded PR envelope", () => {
  const event = {
    taskId: "issue-802",
    executionId: "exec-802-goal-prevalidation",
    eventId: "evt-pr-803-opened-20261222",
    occurredAt: "2026-12-22T06:36:11Z",
    runId: null
  };
  const wrongEmbedded = renderLegacyEventMetadata({ ...event, taskId: "issue-999", eventId: "evt-wrong-embedded" });
  const mergeSha = "3".repeat(64);
  const commit = {
    sha: mergeSha,
    committedAt: "2026-12-22T06:56:00Z",
    message: "Merge with authoritative trailers\n\n" + wrongEmbedded + "\n\nTask-Id: " + event.taskId + "\nExecution-Id: " + event.executionId + "\nEvent-Id: " + event.eventId + "\nOccurred-At: " + event.occurredAt
  };
  const errors = [];
  const seen = new Map([[event.eventId, { source: "PR #803", metadata: event }]]);
  const metadata = validateCommitMetadata(commit, "PR #803 merge commit " + mergeSha, seen, errors, true, "PR #803", "PR #803", null, event);
  assert.deepEqual(errors, []);
  assert.equal(metadata.taskId, event.taskId);
  assert.equal(metadata.eventId, event.eventId);
});
