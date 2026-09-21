# Proposal: openshelf docker 服務遷移至 dockerlab (asuspve CT105)

## Why

使用者裁示：把本 repo（openshelf）部署的 docker 服務，從本機 WSL2 docker-desktop 遷移到
`asuspve`(192.168.100.87) 的 `dockerlab` LXC 容器（CT105, 192.168.100.141），並讓儲存空間
透過 NFS 使用 `rawdb`(192.168.100.40) 的 `/volume1/pve`。

## Original Requirement Wording (Baseline)

- "把本repo部署的docker服務遷移到asuspve的dockerlab主機上。並讓儲存空間透過nfs使用rawdb的/volume1/pve"

## 使用者已裁定的四個決策（不可更動）

1. **dockerlab 連線方式** → 查 `wuyangadmin` repo 的 `MANAGED_HOSTS.md`（SSOT）。已查明：
   dockerlab = asuspve CT105，經 `ssh pkcs12@192.168.100.87` → `sudo pct exec 105` 進入。
2. **SQLite DB 落點** → 只有 raw/parsed 走 NFS 到 /volume1/pve；**DB 仍落 CT 本地 ext4**
   （尊重 BR-160000：NFS 上 SQLite 鎖語意會壞、hard mount 阻塞 60s）。
3. **現有資料處理** → 直接 move（不留舊的）。舊位置 rawdb:/volume1/docker/hyerasuno/openshelf。
4. **本機舊容器** → **驗證新部署 OK 後才停**本機容器（中間有重疊期確保不斷服務）。

## 已探明的環境事實（實測，非憑記憶）

- 本機容器 `openshelf-app`，port 8088→8000，Up 10h，image `openshelf-openshelf`。
- 儲存三層：raw(1.4G)/parsed(281M) 走 NFS 到 `rawdb:/volume1/docker/hyerasuno/openshelf`；
  SQLite DB(581M) 落本地 `data/db`；`issues/` 也 bind-mount（BR-223000）。
- asuspve 直達 OK（`ssh pkcs12@192.168.100.87`）；dockerlab CT105 本機直連 SSH 被拒
  （本機無 CT 憑證），須經 asuspve `pct exec 105`。
- dockerlab CT 內：Docker 29.8.1 OK、compose v5.5.1 OK、git OK、rootfs 88G 可用、無 openshelf。
- `/volume1/pve` 已用 systemd automount 掛在 WSL 與 asuspve 雙方的 `/mnt/nas-pve`
  （42TB/52% 已用，現有 dump/images/private/vhd-import）。
- **關鍵阻斷點**：dockerlab CT 內部看不到 /mnt/nas-pve（NFS 未進 CT）。非特權 LXC
  不能自己 mount NFS，須在 asuspve host 掛好再 bind-mount 進 CT（pct set mp），
  或改用 Docker NFS volume driver 讓容器直連 NFS。

## Effective Requirement Description

1. dockerlab CT105 內以 docker compose 跑起 openshelf-app，port 對外可存取。
2. raw/parsed 透過 NFS 落在 rawdb:/volume1/pve/openshelf 下（自舊位置 move 過去）。
3. SQLite DB 落 CT 本地磁碟（非 NFS）；DB 資料自本機遷入。
4. 新部署 health 綠、資料可見後，才停本機舊容器。

## Scope

### IN
- dockerlab CT NFS 接入 /volume1/pve
- 資料 move（raw/parsed 到新 NFS 路徑、DB 到 CT 本地）
- compose 落地 CT、build、up、health 驗證
- 本機舊容器停用（驗證後）

### OUT
- 應用程式碼 / schema / 業務邏輯
- asuspve 其他 VM/CT
- rawdb 上 openshelf 以外資料
- SSH 金鑰產生/改動

## Non-Goals

- 不改 openshelf 應用程式碼、不改 schema。
- 不動 asuspve 上其他 VM/CT（parrot/kali/rpi5/windows）。
- 不動 rawdb NAS 上 openshelf 以外的資料。
- 不重新產生或改動 SSH 金鑰。

## Constraints

- BR-160000：SQLite DB 不得落 NFS。
- BR-223000：issues/ 需 bind-mount 且 host 端 0777。
- 非特權 LXC 不能自 mount NFS。
- 遷移期間本機與新部署不得同時寫同一份 NFS 資料（避免衝突）。

## Impact

- docker-compose.yml 的 volume 路徑（NAS_DIR）需指向新 NFS 位置。
- webctl.sh 的部署目標從本機改為 CT（或 CT 內獨立一份）。
- 本機 openshelf 服務下線，改由 dockerlab 提供。
