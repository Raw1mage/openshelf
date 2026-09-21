# Tasks: openshelf 遷移至 dockerlab (asuspve CT105)

> 連線路徑：`ssh pkcs12@192.168.100.87` → `sudo pct exec 105 -- <cmd>`。
> 每個 `- [x]` 須帶可驗證 artifact（bare 檔名指本 package 內）。

## 1. 前置驗證（已完成的探勘固化）

- [x] 1.1 查明 dockerlab 連線方式 — artifact: design.md（MANAGED_HOSTS.md:586 CT105/192.168.100.141，經 asuspve pct exec 105）
- [x] 1.2 確認 CT NFS 接入 — artifact: design.md（/etc/pve/lxc/105.conf mp0，CT /mnt/pve == rawdb:/volume1/pve，marker 交叉驗證同後端可寫）
- [x] 1.3 確認 CT docker 環境 — artifact: design.md（Docker 29.8.1 / compose v5.5.1 / git / rootfs 88G）

## 2. CT 內建立部署骨架

- [x] 2.1 CT 內建 /opt/openshelf 工作樹與 data/db、issues 本地目錄（DB 落 local-lvm rootfs 非 NFS） — artifact: none (實測 df /opt/openshelf/data/db → /dev/mapper/pve-vm--105--disk--0 local-lvm，非 NFS)
- [x] 2.2 CT 內建 NFS 資料目錄 /mnt/pve/openshelf/{raw,parsed} — artifact: none (實測 df /mnt/pve/openshelf → 192.168.100.40:/volume1/pve)
- [x] 2.3 openshelf 程式碼放進 CT /opt/openshelf（app/ + Dockerfile + requirements.txt） — artifact: none (經 /mnt/nas-pve 中轉區，main.py md5 兩邊一致 4f8018e9)

## 3. compose 改寫（CT 專用）

- [x] 3.1 CT /opt/openshelf/docker-compose.yml：raw/parsed=/mnt/pve/openshelf、DB=/opt/openshelf/data/db 本地、issues 本地 0777、port 8088 — artifact: none (docker compose config = COMPOSE_VALID)
- [x] 3.2 人工確認 compose 無 named volume 落 DB（DD-3，避免間接落 /var/lib/docker→NFS） — artifact: none (grep ^volumes: → NO_NAMED_VOLUME_GOOD，DB 顯式 bind /opt/openshelf/data/db)

## 4. 資料遷移

- [x] 4.1 raw/parsed rsync 舊→新 NFS（volume1/docker/hyerasuno/openshelf → volume1/pve/openshelf），校驗檔數/大小 — artifact: none (raw 45f/1.4G src==dst，parsed 51f/281M src==dst，raw_rc=0 parsed_rc=0)
- [x] 4.2 DB 從本機 data/db 遷入 CT /opt/openshelf/data/db，校驗 sqlite integrity_check — artifact: none (CT md5 92b13dc6 match YES，integrity=ok，works=45 manifestations=45；真 DB 是 openshelf.sqlite 非 0-byte openshelf.db)

## 5. 部署與驗證

- [x] 5.1 CT 內 docker compose build + up — artifact: none (State=running Up, ports 0.0.0.0:8091->8000, image openshelf-openshelf；port 8091 因 8088=pmsmcp 已佔，見 dockerlab-port-registry.md)
- [x] 5.2 CT 內 health 綠 — artifact: none (asuspve curl http://192.168.100.141:8091/api/health → http_code=200)
- [x] 5.3 資料可見：跨網段本機直打 CT → http_code=200；DB works=45/manifestations=45 已於 4.2 坐實 — artifact: none (本機 curl 192.168.100.141:8091/api/health = 200)

## 6. Cutover（使用者裁定：驗證後才停本機）

- [x] 6.1 確認 CT 版對外正常 → 停本機 openshelf 容器 — artifact: none (stop_rc=0，本機 compose ps 空，8088 釋放 local_8088=000)
- [x] 6.2 本機停用後刪除舊 NFS 位置資料 — artifact: none (rm_rc=0，舊 raw/parsed 已刪；新位置 raw45f/parsed51f 完整，CT ct_health=200；新舊不同 volume /volume1/pve vs /volume1/docker/hyerasuno)
- [x] 6.3 event log + 收尾 — artifact: verb:event_record
