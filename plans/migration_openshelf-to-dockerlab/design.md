# Design: openshelf 遷移至 dockerlab (asuspve CT105)

## Context

openshelf 目前跑在本機 WSL2 docker-desktop（port 8088）。使用者要求遷移到 asuspve 的
dockerlab LXC（CT105, 192.168.100.141），儲存透過 NFS 用 rawdb:/volume1/pve。

## Goals / Non-Goals

**Goals**
- dockerlab CT105 內 docker compose 跑起 openshelf，對外可存取。
- raw/parsed 走 NFS 落 rawdb:/volume1/pve/openshelf；DB 落 CT 本地（BR-160000）。
- 驗證新部署 OK 後才停本機舊容器。

**Non-Goals**
- 不改應用碼/schema；不動 asuspve 其他 VM/CT；不動 rawdb 上 openshelf 以外資料；不改金鑰。

## Decisions

- **DD-1 連線路徑**：dockerlab 本機無法直連 SSH（無 CT 憑證）。唯一路徑
  `ssh pkcs12@192.168.100.87` → `sudo pct exec 105 -- <cmd>`。部署全在 CT 內經此跳板執行。

- **DD-2 NFS 儲存（阻斷點已消除）**：實測坐實 CT105 `/etc/pve/lxc/105.conf` 有
  `mp0: /mnt/pve/rawdb,mp=/mnt/pve`，CT 內 `/mnt/pve` == 本機 `/mnt/nas-pve` ==
  `rawdb:/volume1/pve`，同後端、CT 可寫（marker 交叉驗證：CT 建檔本機立即可見，
  控制組查不存在名回 rc=2）。先前「CT 看不到 NFS」是掛載點命名差異的誤判。
  raw/parsed 落 CT 內 `/mnt/pve/openshelf/{raw,parsed}`。

- **DD-3 SQLite DB 落點（尊重 BR-160000）**：DB 不落 NFS，落 CT 本地 rootfs（local-lvm）
  下 `/opt/openshelf/data/db`。**必須顯式 bind 到 rootfs 路徑，不可用 docker named volume**
  （named volume 會落到 /var/lib/docker，而 CT 的 mp1 把 /var/lib/docker 指到 rawdb NFS
  上的 raw disk，等於間接落 NFS，踩 BR-160000）。

- **DD-4 資料遷移（使用者裁定 move 不留舊）**：舊 rawdb:/volume1/docker/hyerasuno/openshelf
  → 新 rawdb:/volume1/pve/openshelf。兩者同一台 NAS 但**不同 volume**，跨 volume 是實體
  複製非 rename，須 rsync 再刪舊。raw 1.4G / parsed 281M。DB 581M 從本機遷入 CT 本地。
  **刪舊押到 cutover 之後**（DD-6）。

- **DD-5 compose 改寫**：CT 內獨立一份 compose。差異：`OPENSHELF_NAS_DIR=/mnt/pve/openshelf`；
  DB volume 改 `/opt/openshelf/data/db:/data/db`；issues bind 落 CT 本地 0777（BR-223000）；
  port 對映依 CT eth0（vmbr0 DHCP）實際 IP 定。

- **DD-6 切換順序（使用者裁定驗證後才停本機）**：(1) CT 部署起、health 綠、資料可見，
  本機保持在跑（重疊期）；(2) 確認 CT 版對外正常 → 停本機容器；(3) 本機停用後才刪舊 NFS 資料。

## Risks / Trade-offs

- **重疊期雙寫衝突** — 緩解：新舊 raw/parsed 是不同 volume 路徑，重疊期各寫各的；
  遷移窗口內不手動觸發 refresh；切換後統一走新路徑。
- **DB 誤落 NFS** — 緩解：DD-3 顯式 bind rootfs，plan-validate 時人工確認 compose 無 named volume。
- **cutover 前刪舊資料** — 緩解：DD-6 明訂刪舊押到本機停用後，可回滾。

## Critical Files

- `docker-compose.yml` — volume 路徑改寫來源（NAS_DIR / DB / issues）。
- `/etc/pve/lxc/105.conf` — CT NFS 掛載證據（mp0）。
- CT 內 `/opt/openshelf/` — 新部署工作樹（compose + DB 本地路徑）。
