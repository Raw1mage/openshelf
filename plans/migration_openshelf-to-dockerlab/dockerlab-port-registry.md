# dockerlab (asuspve CT105 / 192.168.100.141) Docker Port Registry

> 本檔是 dockerlab 上所有 docker 服務對外 port 的 SSOT。使用者裁示（2026-09-21）：
> 「由 agent 自動為 dockerlab 上每個 docker 安排 ports，後面還有很多 docker 排隊進駐。」
> 每次新 docker 進駐 dockerlab，先查本表取下一個未用 port，落地後回寫本表。

## 分配規則

- **系統埠**（勿佔）：22 (ssh)、25 (smtp)。
- **既有服務段**：8088-8099 已由既有服務起用，見下表。
- **應用服務段**：openshelf 起，8091 起遞增（避開 8088-8090 既有語意）。
- **反向代理/特殊段**：9000+ 由既有 openproject 等佔用，新服務避開。
- 容器內 port 不受此表約束（此表只管 host/CT 對外映射）。

## 已分配（2026-09-21 盤點 + 本次遷入）

| 對外 port | 服務 | 容器名 | 狀態 | 備註 |
|---|---|---|---|---|
| 8088 | pmsmcp | pmsmcp | Up (healthy) | 既有 |
| 9003 | openproject | openproject | Up | 既有，容器內 80 |
| **8091** | **openshelf** | **openshelf-app** | **本次遷入** | 容器內 8000，raw/parsed 走 NFS /volume1/pve，DB 落 CT 本地 |

## 下一個可用

- 應用服務段下一個：**8092**（後續 docker 進駐時取用，取用後回寫本表）。
