# BLE 广播停摆（白灯常亮、扫描不到）排查记录

本文记录 Linkr Bee 在长时间使用后"白灯常亮、BLE 扫描不到、但 USB 串口仍在工作"的
现象、定位过程与当前处置。所有行号对应 Zephyr 4.5.0（`build-zephyr-4.5/zephyr`）
与本仓库当前树。

## 1. 现象

- 状态灯常亮白色。白色在 `src/linkr_status_led.c` 里是 **idle**（无 BLE、无 WiFi），
  不是故障色，所以它只能说明"最后一次刷新时是空闲态"。
- BLE 扫描不到设备；但 USB CDC 控制台仍在输出日志。
- USB 控制台上持续出现：

      <err> linkr_ble_bridge: BLE advertising failed: -12

  每 500 ms 一次（`advertise_retry()` 的退避）。
- `-12` 即 `-ENOMEM`。

## 2. 为什么看门狗没有把它救回来

`src/watchdog.c` 用 `task_wdt` 监督六个通道（startup / system workqueue / UART RX /
UART TX / management request / management TX），超时 60 s，硬件兜底 5 s。每个被监督的
线程在各自循环顶部**无条件**喂狗，例如 `request_thread()`：

    for (;;) {
        linkr_watchdog_feed(LINKR_WDT_MGMT_REQUEST);
        if (k_msgq_get(&request_queue, &request, K_SECONDS(1)) != 0) continue;
        ...
    }

因此"UART 线程活着但广播起不来"这种**功能失效**不在监督范围内，板子会一直假死。

## 3. 广播失败的直接原因：连接对象槽位耗尽

可连接广播在启动时会**预分配一个连接对象**：

    adv.c:911  le_adv_start_add_conn()
    adv.c:916      bt_dev.adv_conn_id = adv->id;
    adv.c:920      conn = bt_conn_add_le(adv->id, BT_ADDR_LE_NONE);
    adv.c:921      if (!conn) return -ENOMEM;      /* 我们看到的 -12 */

真实连接到来时，这个预留对象被"消费"成正式连接，不新建：

    hci_core.c:1451  lookup_state_le(adv_conn_id, peer, ADV_DIR_CONNECTABLE)
    hci_core.c:1454  lookup_state_le(adv_conn_id, BT_ADDR_LE_NONE, ADV_CONNECTABLE)
    hci_core.c:1655  if (!conn) { bt_hci_disconnect(...); return; }   /* 丢弃，不泄漏 */

释放只有三处：`adv.c:1457`（`bt_le_adv_stop()` 且 `BT_ADV_ENABLED` 为真）、
`adv.c:1717`（扩展广播 stop）、`adv.c:2365`（连接完成且 `status != 0`）。

于是 `CONFIG_BT_MAX_CONN=2` 时的账是：

    1 个槽 = 广播预留（广播在跑就一直占着）
    1 个槽 = 当前客户端
    → 余量 = 0

任何需要"第三个"对象的瞬间（客户端断开后对象还没释放完、ATT 过程未结束、广播
stop/start 刷新期间），`bt_le_adv_start()` 必然 `-ENOMEM`；若那个瞬时对象迟迟不释放，
就成了永久假死。这解释了"用一阵、断开之后才死"以及"重启就好"。

## 4. 诊断方法：把计数暴露出来

`main.c` 里加了两个探针，可通过 BLE 管理命令 `@i? ble` 读取（例如 `python3 tools/linkr_ble_terminal.py --cmd '@i? ble' --no-terminal`）：

    @info ble links=1 conns=2 up=1 ghost=1 events=1

| 字段 | 含义 |
|---|---|
| `links` | 应用层记录的链路数 |
| `conns` | `bt_conn_foreach` 数到的对象（refcount>0） |
| `up` | 其中 `BT_CONN_STATE_CONNECTED` 的数量 |
| `ghost` | 第一个非已连接对象的状态码，无则为 -1 |
| `events` | 开机以来 `connected()` 回调次数 |

普通 `@i?` 返回原有六组摘要。剩余空间足够时还会附上计数器，完整计数可单独用 `@i? counters` 查询。

另外每 60 s 在 USB 控制台打一行 `diag: ...`。

**重要**：`ghost=1` 对应 `BT_CONN_STATE_CONNECTING`，而 Zephyr 把
`BT_CONN_ADV_CONNECTABLE`（广播预留）映射成这个公开状态：

    conn.c:3070  case BT_CONN_ADV_CONNECTABLE: return BT_CONN_STATE_CONNECTING;

所以"有 ghost"是**正常现象**，不是泄漏。判断是否异常要看 `conns` 与 `up` 的差是否
超过"一个预留"。

## 5. 当前处置

| 措施 | 位置 | 说明 |
|---|---|---|
| 预留广播对象 | `prj.conf` | 生产配置允许 2 个 BLE 客户端，Zephyr 主机分配 3 个连接对象。应用只分配 2 套发送队列和线程 |
| 广播停摆自愈 | `src/main.c` `advertise_retry()` | 连续失败至少 30 次且距首次失败至少 15 s→ `LOG_ERR` + `LOG_PANIC()` + `sys_reboot()` |
| 遥测 | `src/main.c` `advertising_diagnostics()` / `linkr_diag_tick()` | 见第 4 节 |

## 6. 尚未证实的部分：stop 与连接完成撞车

`bt_le_adv_stop()` 有一个提前返回分支：

    adv.c:1446  if (!atomic_test_bit(adv->flags, BT_ADV_ENABLED)) {
    adv.c:1451      bt_le_adv_delete_legacy();
    adv.c:1452      return 0;            /* 没有调用 le_adv_stop_free_conn() */
    adv.c:1457  le_adv_stop_free_conn(adv, 0);   /* 只有这条路释放预留 */

`le_adv_conn_complete()` 在 `adv.c:2337` 先清 `BT_ADV_ENABLED`，而要等到
`hci_core` 的 `find_pending_connect()` 才消费预留。若在这段窗口里调用
`bt_le_adv_stop()`（本仓库 `ble_name_advertise_refresh()` 改名刷新就会 stop/start），
预留可能无人释放，永久占一个槽。

这是**高置信假设**，尚未在真机上复现确认。验证方法：复发时看重启前那行
`diag: ... conns= up= ghost=` 与 USB 控制台上的
`BLE advertising failed N times in X ms (-12); rebooting`。

建议的上游改动（未编译、未测试）：

    if (!atomic_test_bit(adv->flags, BT_ADV_ENABLED)) {
        if (IS_ENABLED(CONFIG_BT_PERIPHERAL) &&
            atomic_test_bit(adv->flags, BT_ADV_CONNECTABLE)) {
            le_adv_stop_free_conn(adv, 0);
        }
        bt_le_adv_delete_legacy();
        return 0;
    }

按 Zephyr 贡献规范，提交必须由人签署 `Signed-off-by`，AI 参与只写在
`Assisted-by:` 尾注中。

## 7. 复现与验收

1. `@i? ble` 确认 `events` 增长时 `conns` 不跟着无界增长；
2. 反复接入/断开（每轮 `POST /linkr-bee/watch {"on":false}` 后查询一次）后，
   扫描仍能找到设备；
3. USB 控制台不再出现 `BLE advertising failed`；
4. 若出现，持续失败满 15 s 且达到次数门限后，板子在下一次失败时重启并留下第 6 节所述的日志。

## 8. 复位原因跨复位留存

USB CDC 会在复位时重新枚举，看门狗 `printk` 的那行"谁超时"往往发不出去。因此加了一个
跨复位的小记录（`src/watchdog.c`）：

- 存放在 `CONFIG_RESERVE_RTC_MEM` 预留的 RTC 段（`.rtc_timer_data_in_rtc_mem`，
  当前占用 16 B / 24 B）；
- `linkr_reset_note_set()` 在**中断上下文**安全：只做普通写，最后才写 magic；
- 两个写入点：看门狗超时（`watchdog_expired`）、广播放弃（`advertise_retry` 达到
  上限）；
- 下次启动由 `watchdog_init` 读出并 `LOG_WRN("Previous boot ended in ...")`，
  同时保留一份供查询：

      @info reset last_reset=watchdog aux=2 conns=... up=... uptime_ms=... detail=...

  `aux` 是通道序号（0 startup / 1 system workqueue / 2 UART RX / 3 UART TX /
  4 management request / 5 management TX），或广播失败的次数。

验证方式与结果：临时固件卡住 UART RX 线程、超时缩到 30 s，看门狗复位后查询得到
`last_reset=watchdog aux=2`，`uptime` 从零开始——记录确实跨复位存活，且准确指名
到具体属主。测试钩子随后已全部移除，生产固件恢复 60 s 超时。

## 9. 自愈路径的实测与复现限制

### 9.1 双客户端的复现限制

用户报告"DSH 客户端开两个侧边栏同时连上就卡死"。在单台 macOS 上无法复现为**两条并行
链路**：两个 `bee-cli` 进程各自 `connected`，但设备侧始终只有一次 `conn+`、`links=1`
——macOS 把同一台机器上的多个中央复用到了同一条物理链路。以下尝试均如此：
自动发现拨号、`--ble-name` 并发查询、两个 `--serve`（懒连接，未建立）、两个
`--exec` 并发。

结论：该场景需要**两个真正的中央设备**（另一台主机／手机／第二块板），单机压测只能
近似"高频交替拨号"（8 轮并发风暴：8 次连接、0 次广播失败、`adv_fail` 全程为 0）。

### 9.2 自愈与记录路径的实测

以下为加入 15 s 时间门限前的实测记录。用临时钩子让 `advertise_start()` 直接返回 `-ENOMEM`（等价于槽位耗尽的现场），实测：

    [00:00:14.603] <err> BLE advertising failed 30 times in 14529 ms (-12); rebooting

30 次 × 500 ms ≈ 14.5 s 后主动重启；重启后设备继续失败（钩子仍在），说明检测阈值与
复位动作都正确。下次启动从 RTC 记录读出：

    Linkr previous boot ended in advertising: aux=30 conns=0 up=0 uptime=14603 ms detail=4294967284

- `aux=30`：连续失败次数；
- `detail=0xFFFFFFF4`：即 `-12`；
- `conns/up`：做决定时的连接对象数与已建立链路数——现场复发时这两个数字是判定
  "预留没释放 vs 客户端对象没释放"的关键。

验证后钩子已全部移除，生产固件恢复（`FLASH 885716`、`rtc_reserved_seg 16/24`）。

### 9.3 仍需现场确认的一步

真正的"两个侧边栏"触发必须在有两个中央的环境里做。届时若复发，持续失败达到次数与时间门限后设备会重启。重新连接并发送 `@i? ble`，
`@info reset` 行给出上一次复位时的连接数、运行时间及有符号错误码；
`@info ble` 行给出本次启动的连接状态。
