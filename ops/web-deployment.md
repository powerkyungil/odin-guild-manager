# 웹 운영 배포 (hanul-on.site)

`main`에 push하면 `.github/workflows/web.yml`이 점검과 빌드를 실행하고, 배포가 켜져 있으면 hanul-on.site(AWS EC2)에 정적 릴리스를 올린다. `main` 대상 PR에서는 점검과 빌드만 실행한다. 기존 hanulbear.online 배포(`.github/workflows/deploy.yml`)는 따로 그대로 돈다.

```
main push → 점검(node --check, npm 점검, 배포 스크립트 shellcheck)
          → 빌드(scripts/build-web.js → web-release.tgz, Actions 아티팩트 7일 보관)
          → GitHub OIDC로 AWS 역할 사용 → EC2 Instance Connect Endpoint 터널
          → ssh hanulon-web-deploy "deploy <SHA>" < web-release.tgz
          → 서버 /usr/local/sbin/hanulon-web-deploy가 releases/<SHA>에 풀고 current 전환
```

## 빌드 결과물

`npm run build:web`(`node scripts/build-web.js`)은 `build/web/`과 `build/web-release.tgz`를 만든다. 원본 파일은 바꾸지 않는다.

- 포함 파일: `git ls-files` 중에서 다음을 뺀 나머지(현재 37개). 점(.)으로 시작하는 경로, `*.md`, `package.json`, `package-lock.json`, `scripts/`, `ops/`, `server.js`
- `api-config.js` 맨 앞에 `window.ODIN_API_ORIGIN = window.location.origin;` 한 줄을 넣는다. 같은 도메인의 `/api`를 쓰게 하는 줄이다.
- HTML 안의 로컬 JS/CSS 참조를 `?v=<빌드된 파일 sha256 앞 12자리>`로 바꾼다. 기존 수동 버전(`app.js?v=20` 등)도 덮어쓴다. 내용이 바뀐 파일만 주소가 바뀐다.
- `.sha256sums`: 파일별 sha256 목록. 서버가 검사한 뒤 지운다.
- `npm run test:web-build`가 위 규칙을 점검한다. 포함 파일 목록, api-config 한 줄, 페이지 20개의 해시, 쿼리를 빼면 원본과 같은지, 압축 파일 목록을 확인한다.

## 설계: 웹 전용 진입점과 계정

API 진입점(`hanulon-ci-ssh`, `hanulon-ci-deploy`, 계정 `hanulon-deploy`)은 바꾸지 않는다. 웹은 별도로 다음을 둔다.

| 항목            | 값                                                            |
| --------------- | ------------------------------------------------------------- |
| SSH 계정        | `hanulon-web-deploy` (강제 명령 `/usr/local/bin/hanulon-web-ssh`) |
| 강제 명령       | `ops/deploy-web-ssh.sh` → `/usr/local/bin/hanulon-web-ssh`      |
| root 진입점     | `ops/deploy-web.sh` → `/usr/local/sbin/hanulon-web-deploy`      |
| 상태·잠금·기록  | `/var/lib/hanulon-web/` (`deploy.lock`, `deploy.log`, `previous-release`) |

이유:
- API 배포 스크립트는 hanulon_api 저장소가 관리한다. 웹 명령을 섞으면 두 저장소가 같은 파일을 고치게 되고, 한쪽 수정이 다른 쪽 배포를 깨뜨릴 수 있다.
- 계정이 다르면 IAM에서 `ec2:osuser`로 권한을 나눌 수 있다. 웹 저장소의 GitHub 실행은 웹만, API 저장소의 실행은 API만 배포한다.
- 웹 배포는 서비스 중지나 DB 백업이 필요 없는 파일 전환이라 API 절차와 공통점이 적다.

`hanulon-web-deploy`가 받는 명령은 둘뿐이다.
- `check`: nginx 실행과 설정(`nginx -t`), `current` 심링크를 확인한다. 또 `https://hanul-on.site/.deploy-sha`(127.0.0.1로 연결)가 현재 릴리스의 SHA와 같은지 확인한다.
- `<40자 SHA>`: 표준 입력으로 받은 tar.gz를 배포한다.
  - 배포 계정 권한으로 `releases/.staging.*`에 푼다(최대 50MiB).
  - 일반 파일과 디렉터리만 허용한다. 소유자를 root:root로, 권한을 디렉터리 755·파일 644로 맞춘다.
  - `.sha256sums`와 내용·목록이 정확히 같은지 확인한다.
  - 필수 파일(login, menu, boss_schedule, privacy, delete-account, api-config.js, app.js)과 api-config 첫 줄을 확인한다.
  - `.deploy-sha`를 쓰고 `releases/<SHA>`로 옮긴 뒤, `current`를 원자적으로 바꾼다(`ln -sT` 후 `mv -T`).
  - 전환 후 `/.deploy-sha`가 새 SHA로 나오지 않으면 이전 릴리스로 되돌리고 실패로 끝난다. 페이지 파일은 릴리스끼리 같은 경우가 많아 SHA로 비교한다.
  - 같은 SHA가 이미 활성이면 업로드를 읽어 버리고 성공으로 끝난다. 활성이 아닌 같은 SHA 폴더(롤백 뒤 재배포 등)는 새로 푼 것으로 바꾼다.
  - 동시 실행은 `flock`으로 막는다.
  - 릴리스는 최근 5개를 남기고, 현재와 직전 릴리스는 항상 남긴다.

## 1. reader: 서버 설치 (54.117.44.241)

모두 root로 실행한다. 설치 파일은 배포할 커밋에서 꺼내 체크섬을 확인한다.

1. 기존 API 계정 설정을 기준으로 확인한다.
   ```sh
   getent passwd hanulon-deploy
   sshd -T -C user=hanulon-deploy,host=localhost,addr=127.0.0.1 | grep -Ei 'forcecommand|permittty|allowtcpforwarding|x11forwarding|allowagentforwarding'
   ls /etc/ssh/sshd_config.d/ /etc/sudoers.d/
   ```
2. 웹 배포 계정을 만든다. 셸은 API 계정과 같게 하고, 강제 명령이 셸로 실행되므로 nologin은 쓰지 않는다.
   ```sh
   useradd --system --create-home --shell /bin/bash hanulon-web-deploy
   passwd -l hanulon-web-deploy
   ```
3. 진입점을 설치한다(`<commit>`은 병합된 main 커밋).
   ```sh
   git -C <저장소 복제본> fetch origin && git -C <저장소 복제본> checkout <commit>
   install -o root -g root -m 0755 ops/deploy-web-ssh.sh /usr/local/bin/hanulon-web-ssh
   install -o root -g root -m 0755 ops/deploy-web.sh /usr/local/sbin/hanulon-web-deploy
   sha256sum ops/deploy-web-ssh.sh ops/deploy-web.sh /usr/local/bin/hanulon-web-ssh /usr/local/sbin/hanulon-web-deploy
   ```
4. sudoers. 인자 검사는 스크립트가 한다.
   ```sh
   printf 'hanulon-web-deploy ALL=(root) NOPASSWD: /usr/local/sbin/hanulon-web-deploy\n' > /etc/sudoers.d/hanulon-web-deploy
   chmod 0440 /etc/sudoers.d/hanulon-web-deploy
   visudo -cf /etc/sudoers.d/hanulon-web-deploy
   ```
5. sshd 강제 명령. 1번에서 본 `hanulon-deploy` 설정과 같은 항목으로 맞춘다.
   ```sh
   cat > /etc/ssh/sshd_config.d/60-hanulon-web-deploy.conf <<'EOF'
   Match User hanulon-web-deploy
       ForceCommand /usr/local/bin/hanulon-web-ssh
       PermitTTY no
       AllowTcpForwarding no
       AllowAgentForwarding no
       X11Forwarding no
   EOF
   sshd -t && systemctl reload ssh
   ```
6. 배포 폴더를 확인한다. `current`는 `releases/<SHA>`를 가리키는 심링크여야 하고, `.deploy-sha`가 있어야 한다.
   ```sh
   ls -l /var/www/hanulon-web/ && cat /var/www/hanulon-web/current/.deploy-sha
   /usr/local/sbin/hanulon-web-deploy check
   ```
   `check`는 `https://hanul-on.site/.deploy-sha`를 127.0.0.1:443으로 받아 현재 릴리스의 SHA와 비교한다. 지금도 외부에서 200으로 응답하는 경로다. 서버에서 이 주소가 응답하지 않으면 스크립트의 `site_host`나 연결 주소를 실제 nginx 구성에 맞게 고친다.
7. nginx 캐시 설정(선택이지만 권장). 제안 파일은 `ops/nginx/`에 있다.
   - `hanulon-web-cache-map.conf` → `/etc/nginx/conf.d/` (http 블록의 map)
   - `hanulon-web-locations.conf` → `/etc/nginx/sites-enabled/hanulon-web`의 hanul-on.site `server { }` 안에 붙이거나 include
   ```sh
   nginx -t && systemctl reload nginx
   curl -sI https://hanul-on.site/boss_schedule.html | grep -i cache-control        # no-cache
   curl -sI "https://hanul-on.site/app.js?v=$(curl -s https://hanul-on.site/boss_schedule.html | grep -o 'app\.js?v=[0-9a-f]*' | cut -d= -f2)" | grep -i cache-control   # immutable(빌드 배포 이후)
   curl -s -o /dev/null -w '%{http_code}\n' https://hanul-on.site/privacy           # 200
   curl -s https://hanul-on.site/.deploy-sha                                         # 현재 SHA(배포 확인에 쓰므로 막지 않는다)
   ```
   - location 안의 `add_header`는 server 블록의 `add_header`를 덮어쓴다. server 블록에 HSTS 같은 헤더를 추가하게 되면 이 location들에도 같이 넣는다.

## 2. 사용자: AWS 설정

API 배포와 같은 엔드포인트(EICE)와 인스턴스를 쓴다. 보안 그룹은 바꿀 필요가 없다.

권장: 웹 전용 IAM 역할(예: `hanulon-web-deploy`)을 새로 만든다.

1. 신뢰 정책: GitHub OIDC 공급자(`token.actions.githubusercontent.com`)에서 다음 조건만 허용한다.
   - `token.actions.githubusercontent.com:aud` = `sts.amazonaws.com`
   - `token.actions.githubusercontent.com:sub` = 아래 둘 중 저장소 설정에 맞는 값
     - 기본 주체(현재 웹 저장소 설정): `repo:powerkyungil/odin-guild-manager:environment:production`
     - API 저장소처럼 불변 주체를 켰다면: `repo:powerkyungil@92499273/odin-guild-manager@1205802799:environment:production`
   - 현재 설정 확인: `gh api repos/powerkyungil/odin-guild-manager/actions/oidc/customization/sub`
2. 권한 정책: API 배포 역할의 정책을 복사하고 OS 사용자 조건만 바꾼다.
   - `ec2-instance-connect:SendSSHPublicKey`: 운영 인스턴스 한 대, 조건 `ec2:osuser` = `hanulon-web-deploy`
   - `ec2-instance-connect:OpenTunnel`: 같은 엔드포인트, 같은 사설 IP와 포트 22 조건
3. 기존 API 역할을 같이 쓰는 방법도 된다. 신뢰 정책에 위 `sub`를 추가하고 `ec2:osuser`에 `hanulon-web-deploy`를 추가하면 된다. 다만 이 경우 두 저장소가 서로의 계정으로도 접속할 수 있게 되므로 권장하지 않는다.

## 3. 사용자: GitHub 설정 (powerkyungil/odin-guild-manager)

1. **Settings → Environments → New environment**에서 `production`을 만들고, 배포 브랜치를 `main`으로 제한한다.
2. 같은 환경의 변수 `DEPLOY_TARGET`에 JSON을 등록한다. `role`만 웹 역할 ARN이고, 나머지는 API 저장소의 같은 변수 값과 같다(같은 서버).

   | 키            | 값                                             |
   | ------------- | ---------------------------------------------- |
   | `role`        | 2번에서 만든 웹 배포 IAM 역할 ARN              |
   | `endpoint`    | EC2 Instance Connect Endpoint ID               |
   | `endpointDns` | 해당 엔드포인트 DNS 이름                       |
   | `instance`    | 운영 EC2 인스턴스 ID                           |
   | `privateIp`   | 운영 EC2의 사설 IPv4 주소                      |
   | `hostKey`     | 운영 서버 ED25519 SSH 공개키(`ssh-ed25519 AAAA...`) |
3. 저장소 Actions 변수 `PRODUCTION_DEPLOY_ENABLED`는 아직 만들지 않는다. 없거나 `true`가 아니면 main push에서 AWS 배포 잡이 건너뛰어진다.

## 4. 켜는 순서

1. reader: 1장 서버 설치, `hanulon-web-deploy check` 통과
2. 사용자: 2장 AWS, 3장 GitHub 설정
3. 이 브랜치를 main에 병합한다. 이때 기존 `deploy.yml`이 hanulbear.online에 바로 배포하고, `web.yml`은 점검·빌드만 하고 AWS 배포는 건너뛴다.
4. **Actions → Web CI/CD → Run workflow**에서 `main`, `check`를 실행한다. OIDC, 터널, SSH 강제 명령, sudo, nginx 응답까지 확인된다.
5. 같은 화면에서 `deploy`를 실행한다. 로그에 `Active release: <SHA>`가 나오고 `https://hanul-on.site/`가 새 빌드(해시가 붙은 스크립트 주소)로 바뀌었는지 확인한다.
6. 문제가 없으면 Actions 변수 `PRODUCTION_DEPLOY_ENABLED=true`. 이후 main push마다 자동 배포된다.

## hanulbear.online 배포 유지

일원화가 끝날 때까지 `deploy.yml`(hanulbear.online, pm2 `server.js`)을 그대로 함께 돌린다.

- 앱 스토어에 등록된 개인정보처리방침과 계정 삭제 URL이 hanulbear.online의 `/privacy`, `/delete-account`(server.js 라우트)이다. 지금 이 배포를 끊으면 두 페이지가 예전 내용으로 남는다.
- 종료 순서:
  1. nginx에 `/privacy`, `/delete-account` location 반영(제안 파일 포함)
  2. 앱 스토어(Google Play, App Store)의 URL을 `https://hanul-on.site/privacy`, `https://hanul-on.site/delete-account`로 변경하고 심사 반영 확인
  3. hanulbear.online 접속을 hanul-on.site로 리디렉트
  4. `deploy.yml` 삭제
- 두 배포는 서로 독립이다. 한쪽이 실패해도 다른 쪽은 진행된다.

## 롤백

```sh
cat /var/lib/hanulon-web/previous-release          # 직전 릴리스 경로
tail /var/lib/hanulon-web/deploy.log               # 배포 기록
ls -lt /var/www/hanulon-web/releases/              # 남아 있는 릴리스(최근 5개)
ln -sTf /var/www/hanulon-web/releases/<SHA> /var/www/hanulon-web/.current.rollback
mv -Tf /var/www/hanulon-web/.current.rollback /var/www/hanulon-web/current
```

nginx 재시작은 필요 없다. 다음 배포는 롤백 상태에서 평소처럼 진행된다. 아티팩트가 남아 있으면(7일) Actions에서 이전 커밋의 워크플로를 다시 실행해도 된다. 단 main 최신 커밋이 아니면 건너뛰므로, 보통은 서버에서 링크를 바꾼다.
