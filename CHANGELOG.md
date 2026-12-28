# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.1] - 2026-12-28

### Changed

- `pi-helper-core` 의존성을 `^0.2.0`으로 올렸습니다.

## [0.6.0] - 2026-12-15

### Changed

- `pi-helper-core` 의존성을 `^0.1.7`로 올리고, `src/tools/common.ts`의 로컬 `text()` 복사본을 코어의 `toolText` 재노출로 대체했습니다.
- 원격 스크립트 조립(`cd`·환경 변수·`prelude`·`{ ... }` 그룹)을 `src/ssh/command.ts`의 공용 빌더로 통합해 `ssh_exec`, probe, 헬퍼 명령이 같은 검증과 그룹화를 사용합니다.
- `ssh_exec`와 `ssh_ros_diff`의 `timeoutSeconds` 설명을 실제 동작에 맞게 수정했습니다(상한 초과 값은 clamp되지 않고 거부됩니다).

### Fixed

- `ssh_exec`에서 상대 경로 `cwd` 등 원격 셸 준비·전송 오류가 도구 프로미스 거부 대신 `SSH_INVALID_CWD`/`SSH_EXEC_FAILED` 실패 envelope으로 반환됩니다.
- `ssh_host_status`·`ssh_detect_capabilities`·`ssh_ros_diff`·`/ssh-remote on|reconnect`에서 컨테이너가 `running`인데 probe가 실패한 경우 `SSH_CONTAINER_NOT_RUNNING`으로 오진단하지 않고 원격 명령 실패로 보고합니다.
- `ssh_ros_diff`의 `includeGraph` 스크립트에서 `then;` 구문 오류를 수정해 topic/node 그래프 비교가 실제로 실행됩니다.
- `loadSshConfigFile`의 의미 없는 `topLevel` 분기를 제거했습니다.

### Added

- `/ssh-remote on|off|reconnect|hosts`와 `matchHostByCwd`, `ssh_ros_diff`/`collectRosDiff`, 상대 cwd 오류, 실행 중 컨테이너 오진단에 대한 단위 테스트를 추가했습니다.

## [0.5.0] - 2026-12-05

### Added

- 호스트 프로필에 정적 환경 변수 맵 `env`를 지원하고, `~/.ssh/config`의 `Include` 지시어(글롭 및 순환 방지 포함)를 해석합니다.
- `/ssh-remote on`에서 호스트를 생략하면 현재 작업 디렉터리(`localWorkspace`)와 일치하는 호스트 또는 `defaultHost`로 자동 선택합니다.
- `/ssh-remote reconnect` 명령과 `/ssh-remote off`·세션 종료 시 `ControlMaster` 소켓 정리(`ssh -O exit`)를 추가했습니다.
- `/ssh-remote hosts`에 활성(`*`), `[default]`, `[cwd]`, `container:<name>`, `(ro)` 표시와 실제 대상 경로를 출력합니다.
- `ssh_host_status`와 `/ssh-remote on`에서 원격 대상 디렉터리 존재 여부(`workdirExists`)를 확인하고, 컨테이너 프로필 실패 시 SSH 미도달과 컨테이너 중지/미존재(`SSH_CONTAINER_NOT_RUNNING`)를 구분해 진단합니다.
- `ssh_host_status`의 `checkGit` 옵션과 `/ssh-remote status --git`으로 로컬↔원격 Git 커밋·브랜치·dirty 드리프트를 점검할 수 있습니다.
- 로컬과 원격의 ROS/DDS 환경 변수 및 topic/node 그래프를 비교하는 읽기 전용 도구 `ssh_ros_diff`를 추가했습니다.

### Changed

- `host` 인자를 생략한 도구 호출 시 `defaultHost`보다 현재 활성화된 원격 호스트를 우선 사용합니다.
- 원격 capability probe에 `git`, `uv`, `cargo`, `rustc`를 추가하고, Python/Rust 전용 호스트에서는 불필요한 `ros2` 누락 경고를 띄우지 않습니다.

### Fixed

- 컨테이너 프로필에서 호스트 대상으로 `ssh_exec`를 실행할 때 컨테이너용 `prelude`/`env`가 호스트에서 실행되어 실패하던 문제를 수정했습니다.
- `remoteProbeCommand`와 `runRemoteShell`에서 본문을 `{ ... }`로 그룹화해 `prelude` 실패 시 `;`/`||` 뒤 명령이나 나머지 probe가 계속 실행되던 문제를 수정했습니다.
- `assertAlias`, `assertHostname`, `assertUser`에서 `-`로 시작하는 값을 거부하고, `parseSshConfig`에서 큰따옴표(`"..."`)로 감싼 설정 값을 정리합니다.
- Esc로 도구 호출을 취소했을 때 `REMOTE_COMMAND_FAILED` 대신 `SSH_CANCELLED` 오류 코드와 취소 메시지를 반환합니다.
- `/ssh-remote on`·`status` 알림 및 상태바에 컨테이너 프로필의 실제 매핑 경로(`containerWorkdir`)와 컨테이너·읽기전용 상태를 정확히 표시합니다.

## [0.4.0] - 2026-11-23

### Changed

- `allowMutating` 기본값을 `true`로 바꿨습니다. 새로 등록한 호스트는 설정을 고치지 않아도 `allowMutating: true` 호출 인자만 주면 원격 변경 명령이 실행됩니다. 기존처럼 읽기 전용으로 두려면 호스트 프로필에 `"allowMutating": false`를 지정합니다.

## [0.3.0] - 2026-11-23

### Added

- `/helper-doctor`에서 Pi와 헬퍼 버전, 실행 대상, 경로 매핑과 도구체인 상태를 확인할 수 있습니다.

### Fixed

- 컨테이너에서 실행하는 헬퍼 명령에 표준 입력을 전달합니다.
- SSH 마스터 준비와 명령 실행에 하나의 제한 시간을 적용하고, 준비 중인 동시 호출은 개별 취소를 지원합니다.
- 만료되거나 연결에 실패한 SSH 마스터를 다시 준비하며, 직접 연결에서 호출의 출력 파이프를 마스터에 넘기지 않습니다.

## [0.2.1] - 2026-11-02

### Added

- `src/ssh/transport.ts`: `ensureControlMaster()` / `buildMasterArgs()` warm the `ControlPersist` master with `ssh -N -f` and **ignored stdio** before every ssh invocation (probe, `ssh_exec`, and every routed helper command). The daemonized master inherits the stdio of the ssh process that created it; when a tool call created it, the master kept a copy of that call's stderr, so a *completed* command still looked hung and a remote command that never finished held the tool call open indefinitely. With `stdio: 'ignore'` the master only ever owns `/dev/null`.

### Fixed

- `ssh_host_status` and `ssh_detect_capabilities` now pass the tool's abort signal through `probeHost()` / `inspectHost()`. They previously discarded it (`_signal`), so Esc did nothing at all and the tool stayed "running" until its 20 s / 30 s internal timeout.
- `ssh_exec`: `timeoutSeconds` is bounded at 600; larger values are rejected rather than clamped. A model-chosen hour-long timeout is indistinguishable from a hung tool call, and pi does not unblock a tool when the user presses Esc.
- Requires `pi-helper-core` 0.1.5 or newer for the hard deadline: the runner escalates SIGTERM to SIGKILL and reports the collected output even when a descendant still holds an stdio pipe instead of waiting for a `close` event that may never arrive.

## [0.2.0] - 2026-10-22

### Added

- `container` / `containerWorkdir` profile fields: on hosts whose toolchain lives in a container (a robot ROS gateway, for example), helper commands and capability probes now run through `docker exec -w <workdir> <container> bash -lc <script>` instead of on the host. Without this, `/ssh-remote on <robot>` routed ROS tools to a host that has no ROS at all.
- `ssh_exec` takes an optional `container` argument and defaults to the host, so `docker ps` and `systemctl` stay one call away while `ros2 node list` can target the gateway container.
- With a container, local paths map to `containerWorkdir` rather than the host checkout, and an unmappable path still fails closed.
- `test/version.test.ts`: `TOOL_VERSION` must equal `package.json` version, so the response envelope cannot claim a version the package is not.

### Fixed

- The capability probe now runs in the same environment as the commands (container and prelude included). It previously measured the host shell, which reported "ros2 CLI is missing" for a robot whose ROS only exists inside a container.

## [0.1.1] - 2026-10-22

### Fixed

- `0.1.0`은 npm 웹 2FA 흐름을 거쳐 공개되었지만 **provenance가 없습니다**(staged로 만들어진 뒤 같은 버전으로 CI 재배포가 `E409 Cannot publish over previously staged version`으로 막혔습니다). 코드 변경 없이 버전만 올린 `0.1.1`이 **CI(OIDC)에서 provenance와 함께 배포된 첫 버전**이며 `latest`입니다. 새로 설치할 때는 `0.1.1` 이상을 쓰세요.

## [0.1.0] - 2026-10-22

### Added

- `.github/workflows/ci.yml`: Node 20/22/24 matrix running `npm run check`, plus a separate job for the two tests that carry this package's reason to exist (the remote-mutation gate and the `pi-helper-core` seam).
- `.github/workflows/publish.yml`: tag-triggered release that verifies the tag matches `package.json`, runs the full gate, and publishes with npm Trusted Publishing and provenance. The first publish has to be manual, because a trusted publisher can only be configured on a package that already exists.
- `CONTRIBUTING.md`, `SECURITY.md`, `AGENTS.md`: contribution rules, the threat model around remote execution, and the development contract an agent must keep.
- README: support matrix, the `0.y.z` instability notice, and the release procedure including the first-publish bootstrap.
- `src/ssh/transport.ts`: a `CommandTransport` for `pi-helper-core`, so registering it redirects every `pi-ros-helper`, `pi-python-helper`, and `pi-rust-helper` subprocess to a remote host without touching a call site. Connections are multiplexed with `ControlMaster=auto` and `ControlPersist=600`; `BatchMode=yes` turns an interactive password or host-key prompt into an immediate failure instead of a hung tool call.
- `src/ssh/command.ts` + `src/ssh/quote.ts`: remote commands are assembled as `bash -lc '<script>'` with every path and argument quoted for POSIX `sh`, and the wrapped command is `exec`'d so terminating the client does not leave the real process running remotely.
- `src/ssh/profile.ts`: `ssh_config` parsing that copies ssh's own resolution rule (first obtained value wins, later blocks only fill gaps), plus profile validation that rejects a host name starting with `-`, a non-absolute workspace, and a missing `remoteWorkspace` instead of guessing one.
- `src/ssh/config.ts`: a helper config file (`~/.pi/agent/ssh-helper.json`) that carries only what ssh has no concept of — `remoteWorkspace`, `prelude`, `allowMutating`. Unknown keys are rejected, because a silently ignored typo surfaces later as a build in the wrong directory.
- `src/ssh/capability.ts`: a POSIX-only probe (`printf` + `command -v`) that works on the oldest host in a fleet and reports missing tooling as a stated fact rather than as a mystery failure.
- `ssh_host_status`, `ssh_detect_capabilities`, `ssh_exec` tools, and the `/ssh-remote on|off|status|hosts` command.
- `src/session.ts`: activation state, installed only by a user command. A model that could silently redirect every helper tool to another machine has no way to notice it aimed at the wrong one.
- Remote mutation requires `allowMutating: true` for the host **and** `allowMutating: true` in the call; otherwise `ssh_exec` refuses with `SSH_MUTATION_NOT_ALLOWED`.
