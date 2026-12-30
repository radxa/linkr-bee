import { bindingReply, targetIdentityCommand, observedTargetId, observedTargetPath } from "./target_binding.js";
import { monitorSerialExecution } from "./serial_observation.js";
import { createTaskStore, deviceIdentity } from "./agent_tasks.js";
import { available, createSerialAgent } from "./agent_runtime.js";
import { isEndpointUnreachable } from "./agent_config.js";
import { createDeviceExecutor } from "./device_executor.js";
import { requestComputerDownload } from "./local_download.js";
import { renderAssistantMarkdown } from "./agent_markdown.js";
import { requestAccessoryApproval } from "./accessory_control.js";
import { createNoteStore } from "./agent_notes.js";
import { createCommandPolicyStore, formatPolicyList, parsePolicyList } from "./command_policy.js";
import { clearSession, loadSession, saveSession } from "./agent_session.js";
import { addUsage, emptyUsage, estimateCost, formatCost, formatTokens, loadPricing } from "./agent_usage.js";
import { buildTaskReport } from "./agent_report.js";
import { createAgentActivity } from "./agent_activity.js";
import { renderChoiceResult, requestAgentChoice } from "./agent_choices.js";
import { checkpointForTask } from "./agent_task_state.js";
import { randomUuid } from "./random_uuid.js";

/* Smallest usable picker height. The list scrolls, so staying clear of the
 * composer matters more than showing every mode at once. */
const MODE_PICKER_MIN_HEIGHT = 96;

const labels = {
  activityRunning: ["正在处理", "Working"], activityDone: ["执行过程", "Activity"],
  activityError: ["执行遇到问题", "Activity needs attention"], activityStopped: ["已停止的过程", "Interrupted activity"],
  activityCount: ["{count} 项 · {seconds} 秒", "{count} items · {seconds}s"],
  activitySingle: ["1 项 · {seconds} 秒", "1 item · {seconds}s"],
  processNote: ["处理说明", "Progress note"], reasoning: ["思考记录", "Model reasoning"],
  queueTitle: ["补充与排队说明", "About steering and follow-ups"],
  inputHint: ["Enter 发送 · Shift+Enter 换行", "Enter to send · Shift+Enter for newline"],
  inputBusyHint: ["Enter 排队 · Shift+Enter 换行", "Enter to queue · Shift+Enter for newline"],
  ask_user: ["等待你的选择", "Awaiting your choice"],
  choiceTitle: ["选择问题", "Question"],
  jumpLatest: ["回到最新", "Jump to latest"],
  residentBusy: ["常驻任务执行中；停止会取消当前及排队任务。", "Resident task in progress. Stop cancels active and queued tasks."],

  history: ["任务记录与设备", "Tasks and device"], refreshProfile: ["探测设备", "Probe device"],
  noProfile: ["尚未探测设备能力", "Device capabilities not probed"], staleProfile: ["档案已过期，请重新探测", "Profile stale; probe again"],
  forgetTasks: ["清除记录", "Clear records"], recover: ["核实上次任务", "Verify previous task"],
  storageError: ["任务记录无法保存，请检查浏览器存储空间。", "Cannot save tasks; check browser storage."],
  taskNote: ["摘要保存在此浏览器，可能含设备信息。恢复时重新核实，不自动重发命令。", "Summaries are stored in this browser and may contain device information. Recovery verifies current state without replaying commands."],
  probe_device_profile: ["探测设备档案", "Probe device profile"],
  probe_tools: ["检查所需工具", "Check required tools"],
  update_task_plan: ["任务计划与验证记录", "Task plan and verification"],
  planAssessment: ["进度与证据记录；校验仅覆盖列出的预期", "Progress and evidence; verification covers only the listed expectations"],
  get_task_checkpoint: ["检查任务恢复点", "Inspect task checkpoint"],
  load_tools: ["加载任务工具", "Load task tools"],
  toolsLoaded: ["已加载：", "Loaded: "],
  toolsNotExecuted: ["未执行命令；审批要求不变。", "No commands executed; approval requirements are unchanged."],
  steer: ["补充本轮", "Add to current task"], followUp: ["排队下一步", "Queue next step"],
  queueHelp: ["补充在当前工具结束后生效；排队在本轮结束后处理。停止会清空待处理消息。", "Add after the current tool finishes, or queue after this task. Stop clears pending messages."],
  clearQueue: ["清空待处理", "Clear pending"],
  "console-sudo-password": ["等待 sudo 密码，请在终端输入", "Sudo password; enter in terminal"],
  "console-confirmation": ["等待交互确认", "Awaiting confirmation"], "console-pager": ["分页器等待输入", "Pager awaiting input"],
  copy: ["复制", "Copy"], copied: ["已复制", "Copied"], copyFailed: ["复制失败，请手动选择", "Copy failed; select manually"],
  wireCommand: ["实际发送内容", "Wire payload"],
  shellIntegration: ["启用本次 Shell 集成", "Enable session Shell integration"],
  logs: ["执行日志", "Execution log"],
  title: ["Agent", "Agent"], settingsButton: ["设置", "Settings"],
  enterMode: ["进入 Agent 模式", "Enter Agent mode"], exitMode: ["退出 Agent 模式", "Exit Agent mode"],
  showTerminal: ["终端已收起 · 查看终端", "Terminal collapsed · Show terminal"],
  viewSplit: ["显示终端", "Show terminal"], viewFull: ["隐藏终端", "Hide terminal"],
  mode: ["执行档位", "Execution mode"],
  modeCaption: ["档位", "Mode"],
  shiftMode: ["切换执行档位", "Change execution mode"],
  closePicker: ["关闭档位选择", "Close mode selector"],
  fullAuto: ["Full Auto", "Full Auto"], auto: ["Auto · 推荐", "Auto · Recommended"], manual: ["手动", "Manual"],
  "help-full-auto": ["命令直接执行；识别出的破坏性或不可逆命令（递归/强制删除、磁盘与文件系统工具、dd、刷写与引导工具、下载内容管道进 shell、提权、递归改权限）仍需确认。该检测不覆盖脚本或间接执行中的所有操作。", "Commands run without confirmation. Recognized destructive or irreversible commands — recursive/forced deletes, disk and filesystem tools, dd, flashing and bootloader tools, downloaded content piped into a shell, privilege escalation, recursive permission changes — still need your approval. Detection does not cover every operation inside scripts or indirect execution."],
  "help-auto": ["识别到 Shell 提示符时自动执行低风险查询，其余输入需确认；破坏性命令在任何档位都需确认。", "Low-risk queries run at a recognized shell prompt; other input needs approval. Destructive commands need approval in every mode."],
  "help-manual": ["AI 提出命令建议；点击发送后才会输入到被控机。", "AI proposes commands; click Send to enter them on the target."],
  modeChanged: ["档位已切换，对话已保留。本轮已停止，待确认输入已取消；已发送的输入无法撤回。请继续提问。", "Mode changed; conversation retained. This run stopped and pending input was cancelled; sent input cannot be recalled. Ask again to continue."],
  modeChangedIdle: ["已切换档位，可接着当前对话提问。", "Mode changed. You can continue this conversation."],
  automatic: ["自动发送到当前被控机（控制字符已转义）：", "Automatically sending to the target (control characters escaped):"],
  send: ["发送", "Send"], stop: ["停止", "Stop"], clear: ["新对话", "New chat"], close: ["退出", "Exit"],
  shortcuts: ["聚焦：{focus} · Enter 发送 · Shift+Enter 换行 · {send} 补充本轮", "Focus: {focus} · Enter to send · Shift+Enter for newline · {send} to steer a running task"],
  question: ["描述你遇到的问题", "Describe the problem"],
  empty: ["例如：根据当前串口日志，分析系统为什么启动失败。", "For example: why did boot fail, based on the current serial log?"],
  thinking: ["正在分析…", "Analyzing…"], user: ["你", "You"], assistant: ["助手", "Assistant"],
  modelRetryWait: ["模型请求暂时失败，{seconds} 秒后重试（{attempt}/{max}）。可随时停止。", "Model request temporarily failed. Retrying in {seconds}s ({attempt}/{max}). You can stop at any time."],
  modelRetrying: ["正在重试模型请求（{attempt}/{max}）…", "Retrying model request ({attempt}/{max})…"],
  approve: ["发送", "Send"], reject: ["拒绝", "Reject"], approval: ["确认发送到当前被控机（控制字符已转义）：", "Send to the current target? (Control characters are escaped.)"],
  stopped: ["已停止。已发送的串口输入无法撤回；如需中断被控机上的程序，请在终端发送 Ctrl-C。", "Stopped. Already sent input cannot be recalled; use Ctrl-C in the terminal to interrupt the target program."],
  changed: ["设备连接已改变，助手已停止。新连接将使用独立的日志和对话。", "Connection changed; assistant stopped. A new connection uses separate logs and conversation."],
  error: ["请求失败：", "Request failed: "],
  noSecureRandom: ["当前浏览器不支持安全随机数，无法启动助手任务。", "This browser cannot generate a secure ID for the assistant task."],
  endpointUnreachable: ["模型端点没有响应浏览器请求。确认地址可达；浏览器直连还要求端点允许当前来源（CORS），云端服务通常需要自建代理。", "The model endpoint did not answer a browser request. Check that it is reachable; a direct browser call also requires the endpoint to allow this origin (CORS), and hosted providers usually need a proxy."],
  working: ["处理中…", "Working…"], noOutput: ["暂无新的串口输出。", "No new serial output."],
  delivered: ["输入已发送，尚未确认命令执行结果。", "Input sent; command completion is not yet confirmed."],
  "wait-settled": ["输出暂时稳定，仍需核对执行结果。", "Output settled; the execution result still needs verification."],
  "wait-streaming": ["等待时间已到，设备仍在输出。", "Wait deadline reached; output is still streaming."],
  "wait-no-output": ["等待时间已到，尚无新的输出。", "Wait deadline reached without new output."],
  deliveryUnknown: ["传输结果不确定，可能已发送部分输入，请先查看终端。", "Delivery is uncertain; some input may have been sent. Inspect the terminal first."],
  consoleHint: ["串口状态推测", "Console hint"],
  "console-shell": ["Shell 提示符", "Shell prompt"], "console-login": ["等待登录", "Login prompt"],
  "console-password": ["等待密码", "Password prompt"], "console-bootloader": ["引导程序", "Bootloader"],
  "console-panic": ["内核崩溃", "Kernel panic"], "console-unknown": ["暂无法判断", "Unknown"],
  "execution-approved": ["已确认", "Approved"], "execution-sending": ["发送中", "Sending"],
  "execution-sent": ["已发送", "Sent"], "execution-denied": ["已拒绝", "Denied"],
  "execution-cancelled": ["已取消", "Cancelled"], "execution-failed": ["发送未完成", "Send incomplete"],
  "observation-no-output": ["尚未收到后续输出。", "No subsequent output yet."],
  "observation-output-observed": ["已收到后续输出，结果待核实。", "Subsequent output received; verify the result."],
  "observation-prompt-returned": ["检测到 Shell 提示符返回，仍需核对输出。", "A shell prompt returned; the output still needs verification."],
  "observation-interrupted": ["连接或终端输入已变化，已停止关联后续输出。", "Connection or terminal input changed; subsequent output is no longer attributed to this action."],
  verificationNeeded: ["命令已结束，目标结果仍需验证", "Command completed; verify the intended result"],
  sessionRestored: ["已恢复上次对话；历史内容未经核实，操作前请重新读取设备状态。", "Restored the previous conversation. The history is unverified: re-read the device state before acting."],
  fullAutoExpired: ["Full Auto 已到期，执行档位已切回 Auto。", "Full Auto expired. The execution mode is now Auto."],
  fullAutoReconnected: ["设备已重新连接，执行档位已从 Full Auto 回到 Auto。低风险查询仍会自动执行，其他命令按当前规则确认。", "Device reconnected; execution mode changed from Full Auto to Auto. Low-risk queries still run automatically; other commands follow the current approval rules."],
  policyTitle: ["本机命令策略", "Command policy for this device"],
  policyNote: ["只保存在本机，不进入模型请求，也不会出现在导出的报告里。「总是询问」在包括 Full Auto 在内的所有档位都要求确认；「已预先批准」只对完全相同的命令在 Auto 档免确认。", "Kept on this device only: never part of a model request and never written to an exported report. \"Always ask\" requires approval in every mode including Full Auto; \"pre-approved\" skips the click in Auto mode for an exactly identical command."],
  policyAsk: ["总是询问（每行一条）", "Always ask (one per line)"],
  policyAllow: ["已预先批准（每行一条完整命令）", "Pre-approved (one full command per line)"],
  policySave: ["保存策略", "Save policy"],
  policySaved: ["已保存到本机。", "Saved on this device."],
  usageTokens: ["本次对话 token", "Tokens this conversation"],
  usageCost: ["估算费用", "Estimated cost"],
  usageNoPrice: ["未配置费率", "Prices not set"],
  notesTitle: ["设备笔记（跨连接保留）", "Device notes (kept across reconnects)"],
  noteDelete: ["删除", "Delete"],
  exportReport: ["导出报告", "Export report"],
  remember_target_note: ["记录设备事实", "Remember a target fact"],
  read_target_file: ["读取目标机文件", "Read target file"],
  watch_serial_output: ["监视串口输出", "Watch serial output"],
  verify_target_file: ["校验目标机文件", "Verify a target file"],
  verify_target_service: ["校验目标机服务", "Verify a target service"],
  /* The verdict is the application's, so the panel names it in the app's own
   * words rather than leaving the model's phrasing to stand in for it. */
  "verify-match": ["一致", "Match"],
  "verify-mismatch": ["不一致", "Mismatch"],
  "verify-indeterminate": ["无法判定", "Indeterminate"],
  "verify-observed": ["仅测量，未校验", "Measured only, not verified"],
  verifyObservedNote: ["没有提供预期值，这只是测量结果，不构成校验。", "No expectation was supplied: this is a measurement, not a verification."],
  verifyIndeterminateNote: ["目标机没能给出答案，不能据此认定成功或失败。", "The target could not answer; this establishes neither outcome."],
  evidence: ["后续串口输出：", "Subsequent serial output:"],
  moreOutput: ["查看剩余内容", "Show remaining text"],
  partialEvidence: ["本次记录只包含部分输出。可在串口终端查看仍保留的日志。", "This record contains part of the output. The serial terminal shows the retained log."],
  missingHistory: ["部分早期串口日志已移出缓冲区。", "Some earlier serial logs are no longer in the buffer."],
  moreMatches: ["匹配超过 12 条，仅列出前 12 条。", "More than 12 matches found. Showing the first 12."],
  connected: ["已连接", "Connected"], disconnected: ["未连接", "Disconnected"],
  probe_download_tools: ["探测目标机下载工具", "Probe download tools"],
  download_to_target: ["下载到目标机", "Download to target"],
  download_to_computer: ["下载到当前电脑 / 手机", "Download to this computer / phone"],
  run_shell_command: ["执行 Shell 命令", "Run shell command"],
  monitor_serial_execution: ["持续观察执行", "Monitor execution"],
  read_serial_log: ["读取串口日志", "Read serial log"],
  read_web_page: ["读取网页", "Read web page"],
  load_skill: ["加载内置技能", "Load built-in skill"],
  search_radxa_docs: ["查询 Radxa 官方文档", "Find official Radxa docs"],
  "skill-radxa-docs": ["Radxa 官方文档查询", "Official Radxa documentation"],
  "skill-boot-diagnosis": ["启动故障诊断", "Boot diagnosis"],
  "skill-network-diagnosis": ["网络故障排查", "Network diagnosis"],
  "skill-download-verification": ["下载与校验", "Download and verification"],
  skillLoaded: ["已加载处理流程，后续操作遵循当前执行档位。", "Workflow loaded. Actions still follow the current execution mode."],
  boardPromptActive: ["已启用板载提示词", "Board prompt active"],
  "docs-published": ["Radxa 文档站", "Published Radxa documentation"],
  "docs-repository": ["Radxa 官方文档源码", "Official Radxa documentation source"],
  docsNavigation: ["已查找文档入口，需读取正文确认适用条件。", "Found documentation links; read the pages to check applicable conditions."],
  search_serial_log: ["查找串口日志", "Find serial evidence"],
  noMatches: ["当前范围内没有匹配内容", "No matches in this window"],
  readRange: ["读取范围", "Read range"],
  get_device_status: ["读取设备状态", "Read device status"],
  send_serial_input: ["请求发送串口输入", "Request serial input"],
  get_accessory_diagnostics: ["读取配件诊断", "Read accessory diagnostics"],
  set_uart_config: ["修改桥接串口参数", "Change bridge UART settings"],
  wifi_scan: ["扫描附近 WiFi", "Scan nearby WiFi"],
  set_wifi: ["配置配件 WiFi", "Configure accessory WiFi"],
  set_webdav: ["配置日志上传", "Configure log upload"],
  wait_for_serial_output: ["等待串口输出", "Wait for serial output"],
  inspect_serial_execution: ["核查执行结果", "Inspect execution"],
};

export function createAgentPanel({ button, workspace, terminal, settings, bindingControl, accessory = null, readBoardPrompt = null, resident = null, openSettings, onError = null, onOpen, onClose, onLayout, focusTerminal, getLang, getStatus, readLog, prepareInput, sendInput, onExecutionRecord = null, readExecutionEvents = null, onBusyChange = null }) {
  if (!available) return null;
  button.hidden = false;
  const text = (key) => labels[key]?.[getLang().startsWith("zh") ? 0 : 1] || key;
  const dialog = document.createElement("section");
  dialog.className = "agent-panel window-surface";
  dialog.id = "agentPanel";
  dialog.hidden = true;
  dialog.setAttribute("role", "region");
  dialog.setAttribute("aria-labelledby", "agentTitle");
  // This template is constant; model responses and UART content use textContent.
  dialog.innerHTML = `
    <header class="agent-header window-header"><div class="agent-heading"><strong id="agentTitle" data-ai="title"></strong>
      <button type="button" class="agent-gear" id="agentModeButton" aria-controls="agentModePicker" aria-expanded="false">
        <span class="agent-gear-track" aria-hidden="true"><i></i><i></i><i></i><b></b></span>
        <span class="agent-gear-label"><span class="agent-gear-caption" data-ai="modeCaption"></span><span id="agentActiveMode" aria-live="polite"></span><span id="agentModeCountdown" class="agent-mode-countdown" aria-hidden="true"></span></span>
        <svg class="agent-gear-chevron" aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m4 6 4 4 4-4"/></svg>
      </button></div>
      <div class="agent-actions"><button type="button" class="btn agent-view-toggle" id="agentToggleTerminal" aria-controls="terminalCard" aria-pressed="false"><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 10h18"/></svg></button>
      <button type="button" class="btn" id="agentSettingsButton" data-ai="settingsButton" aria-controls="controlsPanel"></button>
      <button type="button" class="btn" id="agentNew"><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M12 5v14M5 12h14"/></svg><span data-ai="clear"></span></button>
      <button type="button" class="btn" id="agentClose" data-ai="close"></button></div></header>
    <fieldset class="agent-mode-picker window-surface" id="agentModePicker" hidden aria-label="Execution mode">
      <legend class="agent-mode-legend" data-ai="mode"></legend>
      <div class="agent-mode-title window-header"><strong data-ai="shiftMode"></strong><button type="button" class="icon-btn" id="agentModeClose"><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75"><path d="m6 6 12 12M6 18 18 6"/></svg></button></div>
      <div class="agent-mode-options">
        <label><input type="radio" name="agentMode" value="manual"><span class="agent-mode-option"><b class="agent-mode-gear" aria-hidden="true">M</b><span><strong data-ai="manual"></strong><small data-ai="help-manual"></small></span></span></label>
        <label><input type="radio" name="agentMode" value="auto" checked><span class="agent-mode-option"><b class="agent-mode-gear" aria-hidden="true">A</b><span><strong data-ai="auto"></strong><small data-ai="help-auto"></small></span></span></label>
        <label><input type="radio" name="agentMode" value="full-auto"><span class="agent-mode-option"><b class="agent-mode-gear" aria-hidden="true">F</b><span><strong data-ai="fullAuto"></strong><small data-ai="help-full-auto"></small></span></span></label>
      </div>
    </fieldset>
    <p id="agentConsole" class="agent-console"></p>
    <details class="agent-history" id="agentHistory"><summary data-ai="history"></summary>
      <p data-ai="taskNote"></p><p id="agentProfile"></p>
      <div id="agentNotes"></div>
      <details class="agent-policy" id="agentPolicy">
        <summary data-ai="policyTitle"></summary>
        <p data-ai="policyNote"></p>
        <label class="field"><span class="field-label" data-ai="policyAsk"></span>
          <textarea id="agentPolicyAsk" rows="2" spellcheck="false"></textarea></label>
        <label class="field"><span class="field-label" data-ai="policyAllow"></span>
          <textarea id="agentPolicyAllow" rows="2" spellcheck="false"></textarea></label>
        <div class="agent-actions"><button class="btn btn-primary" type="button" id="agentPolicySave" data-ai="policySave"></button></div>
        <p id="agentPolicyStatus" class="field-hint" role="status"></p>
      </details>
      <div class="agent-actions"><button class="btn" type="button" id="agentProbe" data-ai="refreshProfile"></button><button class="btn" type="button" id="agentExport" data-ai="exportReport"></button><button class="btn" type="button" id="agentForget" data-ai="forgetTasks"></button></div>
      <div id="agentTasks"></div><p id="agentStorageError" role="status"></p></details>
    <div id="agentActiveContext" class="agent-active-context" aria-live="polite" hidden></div>
    <div id="agentMessages" class="agent-messages" role="log" aria-live="polite" tabindex="-1"><p class="agent-empty" data-ai="empty"></p></div>
    <p id="agentResidentStatus" class="agent-status" role="status" hidden></p>
    <p id="agentStatus" class="agent-status" role="status"></p>
    <div class="agent-transcript-footer"><p id="agentUsage" class="agent-usage" role="status"></p>
      <button type="button" class="btn" id="agentJumpLatest" aria-controls="agentMessages" data-ai="jumpLatest" hidden></button></div>
    <div id="agentQueueControls" class="agent-queue-controls" hidden>
      <details class="agent-queue-help" id="agentQueueHelp"><summary data-ai="queueTitle"></summary><p data-ai="queueHelp"></p></details>
      <div class="agent-actions" id="agentQueueActions"><button class="btn" type="button" id="agentSteer" data-ai="steer"></button><button class="btn" type="button" id="agentFollowUp" data-ai="followUp"></button></div>
      <div id="agentQueue" role="status"></div><button class="btn" type="button" id="agentClearQueue" data-ai="clearQueue" hidden></button>
    </div>
    <form id="agentForm" class="agent-form"><label class="agent-question"><span data-ai="question"></span>
      <textarea id="agentQuestion" rows="1" maxlength="4000" aria-describedby="agentInputHint" required></textarea></label>
      <div class="agent-actions"><button class="btn" id="agentStop" type="button" data-ai="stop" disabled></button>
      <button class="btn btn-primary" id="agentAsk" type="submit"><svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button></div><span id="agentInputHint" class="agent-input-hint"></span></form>`;
  const terminalPeek = document.createElement("button");
  terminalPeek.type = "button";
  terminalPeek.className = "agent-terminal-peek";
  terminalPeek.id = "agentShowTerminal";
  terminalPeek.hidden = true;
  terminalPeek.setAttribute("aria-controls", terminal.id);
  workspace.append(terminalPeek, dialog);
  button.setAttribute("aria-controls", dialog.id);
  button.setAttribute("aria-pressed", "false");
  const $ = (id) => dialog.querySelector(`#${id}`);
  const messages = $("agentMessages");
  const activeContext = $("agentActiveContext");
  const activeSkills = new Set();
  // null means unread (or temporarily unavailable). An empty reply is valid.
  let boardPrompt = null;
  let boardPromptRevision = 0;
  function invalidateBoardPrompt() {
    boardPromptRevision++;
    boardPrompt = null;
    renderActiveContext();
  }
  function renderActiveContext() {
    if (!activeContext) return;
    const badges = [];
    if (boardPrompt) badges.push(text("boardPromptActive"));
    for (const skill of activeSkills) {
      const key = `skill-${skill}`;
      badges.push(Object.prototype.hasOwnProperty.call(labels, key) ? text(key) : skill);
    }
    activeContext.hidden = badges.length === 0;
    activeContext.replaceChildren(...badges.map((label) => {
      const chip = document.createElement("span");
      chip.className = "agent-context-chip";
      chip.textContent = label;
      return chip;
    }));
  }
  const jumpLatest = $("agentJumpLatest");
  /* A reader who is looking at the end of the transcript wants the next tool row
   * in view; one who scrolled back up is reading history and must not be dragged
   * down. The flag is sticky because growing content does not fire a scroll event:
   * measuring only after a row was added would read "far from the bottom" for a
   * row that just pushed the view there. 64px covers the pixels a render adds. */
  const nearBottom = () => messages.scrollHeight - messages.scrollTop - messages.clientHeight < 64;
  let followBottom = true;
  function scrollToLatest() {
    followBottom = true;
    jumpLatest.hidden = true;
    messages.scrollTop = messages.scrollHeight;
  }
  const keepBottom = () => {
    if (!followBottom && !nearBottom()) return;
    scrollToLatest();
  };
  messages.addEventListener("scroll", () => {
    followBottom = nearBottom();
    jumpLatest.hidden = followBottom;
  }, { passive: true });
  jumpLatest.addEventListener("click", () => {
    messages.focus({preventScroll: true});
    scrollToLatest();
  });
  const activity = createAgentActivity({messages, text, onChange: keepBottom});
  const reasoningBlocks = new Map();
  const modeButton = $("agentModeButton");
  const modePicker = $("agentModePicker");
  const viewToggle = $("agentToggleTerminal");
  const modeOptions = [...dialog.querySelectorAll('[name="agentMode"]')];
  let runner = null;
  let opened = false;
  let opening = false;
  let keyboardOpen = false;
  let editingAgent = false;
  /* A narrow window opens the assistant alone; a wide one keeps both panes on
   * screen, which is the state its toggle then leaves. Either way the choice is
   * session-only and starts over the next time the panel opens. */
  const defaultViewMode = () => (window.innerWidth < 960 ? "agent" : "split");
  let viewMode = defaultViewMode();
  let viewModeExplicit = false;
  let awaitingChoice = false, peekWhileChoosing = false;
  let layoutRaf = 0;
  // Session-only preference: a fresh app starts in recommended Auto mode.
  let executionMode = "auto";
  let fingerprint = "";
  let busy = false;
  let stopping = false;
  let revokedResidentTask = null;
  const isResidentBusy = () => resident?.isBusy?.() === true;
  let version = 0;
  let eventVersion = 0;
  let answer = null;
  let streamSource = "";
  let streamFrame = 0;
  function flushStream() {
    if (streamFrame) { cancelAnimationFrame(streamFrame); streamFrame = 0; }
    if (answer && streamSource) {
      renderAssistantMarkdown(answer, streamSource, { append: false });
      keepBottom();
    }
  }
  function scheduleStream() {
    if (streamFrame) return;
    streamFrame = requestAnimationFrame(() => {
      streamFrame = 0;
      if (answer && streamSource) {
        renderAssistantMarkdown(answer, streamSource, { append: false });
        keepBottom();
      }
    });
  }
  let activeInputRow = null;
  const toolRows = new Map();
  const executionRows = new Map();
  let bindingController = null;
  let bindingAutomatic = false;
  let bindingState = null;
  let rememberedProfile = null;
  let autoIdentitySession = null;
  /* Notes are part of the status the assistant sees, so get_device_status shows
   * them without a separate tool; the executor keeps them out of its own
   * decisions, they are context for the model. */
  const agentStatus = () => { const status = currentStatus();
    return {...status, notes: noteStore.list(deviceIdentity(status))}; };
  const device = createDeviceExecutor({ getStatus: agentStatus, readLog, readExecutionEvents, prepareInput, sendInput, onRecord: record => { onExecutionRecord?.(record); renderExecution(record); },
    getCommandPolicy: () => policyStore.get(deviceKeyOf()),
    /* Full Auto ended by itself: say so, because the next command will need a
     * click and the user should know why. */
    onModeTimeout: () => {
      runner?.fullAutoExpired();
      executionMode = device.mode;
      refreshLang();
      $("agentStatus").textContent = text("fullAutoExpired");
    } });
  let observeTimer = null;
  const safeGetItem = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const safeStorage = {
    getItem: safeGetItem,
    setItem: (key, value) => { try { localStorage.setItem(key, value); } catch { /* ignore blocked/full storage */ } },
    removeItem: (key) => { try { localStorage.removeItem(key); } catch { /* ignore blocked storage */ } },
  };
  const taskStore = createTaskStore({ getItem: safeGetItem, setItem: (key,value) => localStorage.setItem(key,value) });
  const noteStore = createNoteStore({ getItem: safeGetItem, setItem: (key,value) => localStorage.setItem(key,value) });
  const policyStore = createCommandPolicyStore({ getItem: safeGetItem, setItem: (key,value) => localStorage.setItem(key,value) });
  /* The device identity must come from the raw app status: asking the executor
   * would re-enter getCommandPolicy() and recurse. */
  const currentStatus = () => ({ ...getStatus(), targetBinding: bindingState, rememberedProfile });
  const deviceKeyOf = () => deviceIdentity(currentStatus());
  let conversationUsage = emptyUsage();
  let countdownTimer = null;
  let displayTranscript = [];
  let restoredMessages = null;
  let sessionDeviceKey = null;
  let sessionSession = null;
  let sessionTimer = null;
  const offeredSessions = new Set();
  let currentTask = null, recovery = null;
  let taskTimer = null;
  let historySignature = "";
  /* Token use is per conversation: it resets with the conversation, not with the
   * page, and prices are display-only so editing them never stops a run. */
  function renderUsage() {
    const el = $("agentUsage");
    if (!conversationUsage.totalTokens) { el.textContent = ""; return; }
    const cost = estimateCost(conversationUsage, loadPricing(safeStorage));
    el.textContent = [
      `${text("usageTokens")} ${formatTokens(conversationUsage.totalTokens)}`,
      `↑${formatTokens(conversationUsage.input)} ↓${formatTokens(conversationUsage.output)}`
        + (conversationUsage.cacheRead ? ` ⚡${formatTokens(conversationUsage.cacheRead)}` : ""),
      cost ? `${text("usageCost")} ~$${formatCost(cost.total)}` : text("usageNoPrice"),
    ].join(" · ");
  }

  /* Full Auto carries a visible deadline, so "why did it stop asking?" is
   * answered on screen rather than in a manual. */
  function countdownSuffix() {
    const expiresAt = device.getStatus().executionModeExpiresAt;
    if (!expiresAt) return "";
    const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    return ` · ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
  }
  function startCountdown() {
    if (countdownTimer !== null) return;
    countdownTimer = setInterval(() => {
      if (!opened || !device.getStatus().executionModeExpiresAt) {
        clearInterval(countdownTimer); countdownTimer = null;
        if (opened) refreshMode();
        return;
      }
      $("agentModeCountdown").textContent = countdownSuffix();
    }, 1000);
  }

  const sessionStorage = safeStorage;
  /* The conversation survives a reload per device. Restored content is marked
   * unverified on screen and compacted by the runtime, so the assistant still
   * has to read the device before it acts. */
  function renderSession(key) {
    const session = key ? loadSession(sessionStorage, key) : null;
    const lastTask = taskStore.list(key)[0];
    if (lastTask?.checkpoint?.pendingExecutions?.length) recovery = {goal:lastTask.goal,summary:lastTask.summary,checkpoint:lastTask.checkpoint};
    displayTranscript = session?.display || [];
    restoredMessages = session?.messages?.length ? session.messages : null;
    activity.reset();
    messages.replaceChildren();
    scrollToLatest();
    if (!session) {
      const empty = document.createElement("p");
      empty.className = "agent-empty";
      empty.textContent = text("empty");
      messages.append(empty);
      return;
    }
    for (const entry of session.display) {
      if (entry.role === "ask_user") renderChoiceResult(addMessage("ask_user"), entry, getLang());
      else addMessage(entry.role, entry.text, {process:entry.kind === "activity"});
    }
    activity.finish();
    const note = document.createElement("p");
    note.className = "agent-note";
    note.textContent = text("sessionRestored");
    messages.append(note);
    messages.scrollTop = messages.scrollHeight;
  }
  /* Stored under the key the transcript on screen belongs to, not under whatever
   * device happens to be current when a debounced save fires. */
  function saveCurrentSession() {
    if (!sessionDeviceKey) return;
    // Before the next question creates a runner, the restored history is still
    // the model's history. A second pagehide must not overwrite it with [].
    let snapshotMessages = restoredMessages || [];
    try { snapshotMessages = runner?.snapshot?.() ?? snapshotMessages; } catch { /* Keep restored history. */ }
    saveSession(sessionStorage, sessionDeviceKey, { display: displayTranscript, messages: snapshotMessages });
  }
  function scheduleSessionSave() {
    if (sessionTimer !== null) return;
    sessionTimer = setTimeout(() => { sessionTimer = null; saveCurrentSession(); }, 500);
  }
  /* The device identity is a snapshot of what the app knows so far: the device
   * id and the UART format arrive after the connection does, and a run can learn
   * them mid-conversation. Three cases have to stay apart:
   *
   * - a refined identity inside one connection is the same board, so the live
   *   conversation stays on screen and only moves to its new storage key;
   * - a new connection means another board: the panel was cleared on purpose, so
   *   nothing is put back, though a board seen for the first time on this page
   *   does get its stored conversation offered;
   * - a reload starts a fresh page, which is why the offer is per page: a
   *   reconnect must not resurrect what the connection change just dropped. */
  function syncSession() {
    const status = device.getStatus(), key = deviceKeyOf();
    const connection = status.sessionId ?? null, sameConnection = sessionSession === connection;
    if (sameConnection && key === sessionDeviceKey) return;
    const hadConversation = displayTranscript.length > 0 || Boolean(restoredMessages);
    // The conversation moves to the better key; the earlier copy under the
    // half-known identity would otherwise resurface as a stale duplicate.
    if (sameConnection && hadConversation) {
      const previous = sessionDeviceKey;
      sessionDeviceKey = key;
      if (previous) clearSession(sessionStorage, previous);
      scheduleSessionSave();
      return;
    }
    sessionDeviceKey = key;
    sessionSession = connection;
    if (hadConversation || !key || offeredSessions.has(key)) return;
    offeredSessions.add(key);
    renderSession(key);
  }
  function clearCurrentSession() {
    clearSession(sessionStorage, sessionDeviceKey || deviceKeyOf());
    displayTranscript = [];
    restoredMessages = null;
  }

  function persistTask() {
    if (!currentTask) return;
    currentTask.checkpoint = checkpointForTask(currentTask, device.getStatus());
    try { taskStore.save(currentTask); } catch { $("agentStorageError").textContent = text("storageError"); }
  }
  function scheduleTaskSave() {
    if (taskTimer !== null) return;
    taskTimer = setTimeout(() => { taskTimer = null; persistTask(); }, 500);
  }
  const editingPolicy = () => ["agentPolicyAsk", "agentPolicyAllow"].includes(document.activeElement?.id);
  function refreshHistory() {
    const status = device.getStatus(), profile = status.profile;
    $("agentProfile").textContent = profile ? [profile.stale && text("staleProfile"), profile.model || profile.system, profile.os, profile.storage, profile.tools.join(", ")].filter(Boolean).join("\n") : text("noProfile");
    $("agentProbe").disabled = busy || isResidentBusy() || !status.connected;
    $("agentForget").disabled = busy;
    const key = deviceIdentity(status);
    const tasks = taskStore.list(key);
    const notes = noteStore.list(key);
    $("agentExport").disabled = !tasks.length && !notes.length && !device.getRecords().length;
    const signature = JSON.stringify([key,busy,isResidentBusy(),tasks,notes,getLang()]);
    if (signature === historySignature) return;
    historySignature = signature;
    if (!editingPolicy()) refreshPolicy();
    syncSession();
    const notesList = $("agentNotes");
    notesList.replaceChildren();
    if (notes.length) {
      const heading = document.createElement("p");
      heading.textContent = text("notesTitle");
      notesList.append(heading);
      for (const note of notes) {
        const row = document.createElement("p");
        row.className = "agent-note";
        row.textContent = note.evidence ? `${note.text} — ${note.evidence}` : note.text;
        const remove = document.createElement("button");
        remove.type = "button"; remove.className = "btn"; remove.textContent = text("noteDelete");
        remove.addEventListener("click", () => {
          try { noteStore.remove(key, note.id); } catch { $("agentStorageError").textContent = text("storageError"); }
          historySignature = ""; refreshHistory();
        });
        row.append(" ", remove);
        notesList.append(row);
      }
    }
    const list = $("agentTasks"), expanded = new Set([...list.querySelectorAll("details[open]")].map(el => el.dataset.task));
    list.replaceChildren();
    for (const task of tasks) {
      const row = document.createElement("details"), title = document.createElement("summary"), description = document.createElement("p"), restore = document.createElement("button");
      row.dataset.task = task.id; row.open = expanded.has(task.id);
      title.textContent = `${task.status} · ${task.goal}`;
      description.textContent = [task.summary, formatPlan(task.plan)].filter(Boolean).join('\n');
      restore.type = "button"; restore.className = "btn"; restore.textContent = text("recover"); restore.disabled = busy || isResidentBusy();
      restore.addEventListener("click", () => {
        recovery = {goal:task.goal,summary:task.summary,status:task.status,executions:task.executions,plan:task.plan,checkpoint:task.checkpoint};
        $("agentQuestion").value = `${text("recover")}: ${task.goal}`;
        $("agentQuestion").focus();
      });
      row.append(title, description, restore); list.append(row);
    }
  }
  $("agentProbe").addEventListener("click", () => {
    recovery = null;
    $("agentQuestion").value = getLang().startsWith("zh") ? "请使用 probe_device_profile 探测当前目标机，观察执行完成后展示档案。" : "Use probe_device_profile to inspect the current target and report the completed profile.";
    $("agentForm").requestSubmit();
  });
  $("agentForget").addEventListener("click", () => {
    try { taskStore.clear(deviceIdentity(device.getStatus())); currentTask = null; recovery = null; refreshHistory(); }
    catch { $("agentStorageError").textContent = text("storageError"); }
  });
  window.addEventListener("pagehide", () => { persistTask(); saveCurrentSession(); });
  setInterval(() => { if (opened && busy && !document.hidden) device.observe(); }, 1000);


  function refreshLang() {
    renderActiveContext();
    for (const el of dialog.querySelectorAll("[data-ai]")) el.textContent = text(el.dataset.ai);
    button.title = text(opened ? "exitMode" : "enterMode");
    button.setAttribute("aria-label", button.title);
    terminalPeek.textContent = text("showTerminal");
    const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
    const focusKeys = `${modifier}+Shift+K`, sendKeys = `${modifier}+Enter`;
    $("agentQuestion").placeholder = text("question");
    $("agentQuestion").title = text("shortcuts").replace("{focus}", focusKeys).replace("{send}", sendKeys);
    $("agentQuestion").setAttribute("aria-keyshortcuts", "Enter Shift+Enter Control+Enter Meta+Enter Control+Shift+K Meta+Shift+K");
    $("agentAsk").title = `${text("send")} (Enter)`;
    $("agentAsk").setAttribute("aria-label", text("send"));
    $("agentAsk").setAttribute("aria-keyshortcuts", "Enter Control+Enter Meta+Enter");
    button.title += ` (${focusKeys})`;
    refreshMode();
    modePicker.setAttribute("aria-label", text("mode"));
    $("agentModeClose").title = text("closePicker");
    $("agentModeClose").setAttribute("aria-label", text("closePicker"));
    $("agentNew").title = text("clear");
    $("agentNew").setAttribute("aria-label", text("clear"));
    activity.refresh();
    refreshActivity();
    refreshConsole(); refreshHistory();
  }
  function refreshMode() {
    const modeLabel = executionMode === "auto" ? "Auto" : text(executionMode === "full-auto" ? "fullAuto" : executionMode);
    $("agentActiveMode").textContent = modeLabel;
    for (const option of modeOptions) option.checked = option.value === executionMode;
    /* The deadline ticks in its own aria-hidden element: the mode text stays
     * exact for tests and assistive tech, and a per-second live region would
     * only be noise. */
    $("agentModeCountdown").textContent = countdownSuffix();
    modeButton.setAttribute("aria-label", `${text("shiftMode")} · ${modeLabel}`);
    modeButton.title = `${text("shiftMode")} · ${text(`help-${executionMode}`)}`;
    modeButton.style.setProperty("--gear-index", modeOptions.findIndex((option) => option.value === executionMode));
    if (executionMode === "full-auto" && device.getStatus().executionModeExpiresAt) startCountdown();
  }
  function addMessage(role, content = "", {process = false} = {}) {
    if (role === "user") activity.boundary();
    const follow = role === "user" || nearBottom();
    messages.querySelector(".agent-empty")?.remove();
    const row = document.createElement("section");
    row.className = `agent-message agent-${role}`;
    const label = document.createElement("b");
    label.textContent = text(process ? "processNote" : role === "ask_user" ? "choiceTitle" : role);
    const body = document.createElement("div");
    body.className = "agent-message-text";
    if (role === "assistant") renderAssistantMarkdown(body, content);
    else body.textContent = content;
    row.append(label, body);
    const tool = !["assistant", "user", "ask_user", "download_to_computer", "download_to_target"].includes(role);
    if (tool || process) activity.attach(row);
    else messages.append(row);
    if (follow) messages.scrollTop = messages.scrollHeight;
    return body;
  }
  function formatPlan(steps) {
    if (!Array.isArray(steps)) return '';
    const labels = getLang().startsWith('zh') ? {pending:'待执行',in_progress:'进行中',completed:'已完成',blocked:'受阻'} :
      {pending:'Pending',in_progress:'In progress',completed:'Completed',blocked:'Blocked'};
    const zh = getLang().startsWith('zh');
    return text('planAssessment')+'\n'+steps.map((step,index)=>[
      `${index+1}. [${labels[step.status] || step.status}] ${step.title}`,
      step.expectedResult && `${zh?'预期':'Expected'}: ${step.expectedResult}`,
      step.completion && (step.completion === 'verified' ? (zh?'应用校验匹配':'Application verification matched') : (zh?'观察已记录，未证明修复成功':'Observation recorded; repair not verified')),
      step.verification,
      ...(step.evidence || []).map(e=>`${e.id} · ${e.tool} · ${e.subject || ''} · ${e.status}`+
        (e.kind === 'verification' ? '\n'+JSON.stringify(e.expected || {}) : '')),
      step.nextAction && '→ '+step.nextAction,
    ].filter(Boolean).join('\n')).join('\n');
  }
  function refreshActivity() {
    const residentBusy = isResidentBusy();
    const residentTask = resident?.getRunningTaskId?.();
    onBusyChange?.((busy && !stopping) || Boolean(residentTask && residentTask !== revokedResidentTask));
    settings.setBusy(busy || residentBusy);
    $("agentAsk").disabled = $("agentNew").disabled = busy || residentBusy;
    $("agentStop").disabled = !(busy || residentBusy);
    $("agentResidentStatus").hidden = !residentBusy;
    $("agentResidentStatus").textContent = residentBusy ? text("residentBusy") : "";
    $("agentInputHint").textContent = text(busy ? "inputBusyHint" : "inputHint");
    modeButton.disabled = residentBusy;
    for (const option of modeOptions) option.disabled = residentBusy;
  }
  function syncQueueControls() {
    const hasDraft = Boolean($("agentQuestion").value.trim());
    const hasQueued = !$("agentClearQueue").hidden;
    $("agentQueueControls").hidden = !busy || stopping || (!hasDraft && !hasQueued);
    $("agentQueueHelp").hidden = $("agentQueueActions").hidden = !hasDraft;
  }
  function setBusy(value) {
    busy = value;
    if (value) stopping = false;
    if (!value) activity.finish(currentTask?.status === "failed" ? "error" : currentTask?.status === "interrupted" ? "interrupted" : "done");
    refreshHistory();
    refreshActivity();
    syncQueueControls();
    $("agentSteer").disabled = $("agentFollowUp").disabled = true;
    $("agentStatus").textContent = value ? text("thinking") : "";
  }
  // Cancelling a run keeps its history; only explicit context/session resets
  // discard the runner. The active prompt must still settle before another ask.
  function stop(reason, { preserveConversation = true, preserveResidentIndicator = false } = {}) {
    if (currentTask && busy) { currentTask.status = "interrupted"; persistTask(); }
    version++;
    stopping = true;
    // Retire this task's indication on connection/ownership/context changes.
    // Hiding the panel leaves an independently running resident task intact.
    if (!preserveResidentIndicator) revokedResidentTask = resident?.getRunningTaskId?.() || null;
    refreshActivity();
    activity.finish("interrupted");
    runner?.abort();
    $("agentQueue").textContent = '';
    $("agentClearQueue").hidden = true;
    syncQueueControls();
    $("agentSteer").disabled = $("agentFollowUp").disabled = true;
    bindingController?.abort();
    device.cancel();
    if (!preserveConversation) {
      runner = null;
      fingerprint = "";
      activeSkills.clear();
      invalidateBoardPrompt();
    }
    activeInputRow = null;
    toolRows.clear();
    if (reason && busy) addMessage("assistant", text(reason));
    else if (reason === "modeChanged" && displayTranscript.length) $("agentStatus").textContent = text("modeChangedIdle");
    // The active prompt's finally block unlocks the UI once Pi settles.
  }
  function renderExecution(record) {
    if (currentTask) {
      currentTask.executions = [...currentTask.executions.filter(e => e.id !== record.id), record];
      // This callback precedes the first transport byte. Persist the uncertain
      // request now, so a backgrounded/killed page cannot lose it to debounce.
      if (record.delivery === 'unknown') persistTask();
      else scheduleTaskSave();
    }
    let body = executionRows.get(record.id);
    if (!body) {
      if (record.shellTracking?.phase === "setup" && !busy && !isResidentBusy()) activity.boundary();
      body = activeInputRow || addMessage(record.shellTracking?.phase === "setup" ? "shellIntegration" : "send_serial_input");
      body.dataset.execution = record.id;
      executionRows.set(record.id, body);
    }
    const waiting = record.state === "awaiting-approval";
    if (waiting) activity.reveal(body);
    const heading = waiting ? text("approval") : `${record.mode} · ${text(`execution-${record.state}`)}`;
    const details = record.executionStatus === "completed" ? `Exit code: ${record.exitCode} · ${text("verificationNeeded")}` : record.delivery === "sent" ? `${text("delivered")}\n${text(`observation-${record.observation}`)}`
      : record.delivery === "unknown" ? text("deliveryUnknown") : "";
    const expanded = body.querySelector(".agent-execution-evidence")?.open || false;
    body.replaceChildren();
    const status = document.createElement("p");
    if (record.executionStatus === "completed" || record.observationClosed || ["denied","cancelled","failed"].includes(record.state)) body.dataset.finishedAt ||= String(Date.now());
    const elapsed = Math.max(0, Math.floor((Number(body.dataset.finishedAt) || Date.now()) - Date.parse(record.createdAt || new Date().toISOString())) / 1000);
    status.textContent = `${heading} · ${elapsed.toFixed(1)} s\n${details}${record.waitingFor ? "\n" + text(`console-${record.waitingFor}`) : ""}${record.error ? "\n" + record.error : ""}`;
    const command = document.createElement("pre"), copy = document.createElement("button");
    command.textContent = (record.command ?? record.payload).replace(/[\x00-\x08\x0b-\x1f\x7f]/g,
      character => "\\x" + character.charCodeAt(0).toString(16).padStart(2, "0"));
    copy.type = "button"; copy.className = "btn"; copy.textContent = text("copy");
    copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(record.command ?? record.payload); copy.textContent = text("copied"); } catch { copy.textContent = text("copyFailed"); } });
    body.append(status, command, copy);
    if (record.command !== undefined && record.command !== record.payload) {
      const wire = document.createElement("details"), summary = document.createElement("summary"), payload = document.createElement("pre");
      wire.className = "agent-wire-payload"; summary.textContent = text("wireCommand"); payload.textContent = JSON.stringify(record.payload);
      wire.append(summary, payload); body.append(wire);
    }
    if (record.download) {
      const download = document.createElement("p");
      download.textContent = `${text("download_to_target")} · ${record.download.path}\n${record.download.downloader} · ${record.download.status || "in progress"}\n${record.download.bytes ?? "?"} bytes · SHA-256: ${record.download.sha256 || "pending"}\nExpected SHA-256: ${record.download.expectedSha256 || "not provided (computed only)"}`;
      body.append(download);
    }
    if (record.evidence || record.evidenceTruncated) {
      const log = document.createElement("details"), summary = document.createElement("summary"), output = document.createElement("pre");
      log.className = "agent-execution-evidence"; log.open = expanded; summary.textContent = text("logs");
      output.textContent = [record.evidenceTruncated && text("partialEvidence"), record.evidence].filter(Boolean).join("\n");
      log.append(summary,output); body.append(log);
    }
    let actions = body.parentElement.querySelector(".agent-actions");
    if (waiting && !actions) {
      actions = document.createElement("div");
      actions.className = "agent-actions";
      for (const [label, className, act] of [
        ["approve", "btn btn-primary", () => device.approve(record.id)],
        ["reject", "btn", () => device.reject(record.id)],
      ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = className;
        button.textContent = text(label);
        button.addEventListener("click", act);
        actions.append(button);
      }
      body.after(actions);
    }
    actions?.querySelectorAll("button").forEach((button) => { button.disabled = !waiting; });
    if (record.observationClosed && !busy && !isResidentBusy()) {
      activity.finish(record.executionStatus === "completed" ? "done" : "error");
    }
    keepBottom();
    refreshConsole();
  }
  function refreshConsole() {
    const status = device.getStatus();
    if (bindingState?.verified && status.profile && !status.profile.stale) {
      try { localStorage.setItem(`linkr-target-profile:${bindingState.targetId}`, JSON.stringify(status.profile)); } catch { /* optional history cache */ }
    }
    $("agentConsole").textContent = `${text("consoleHint")} · ${text(`console-${status.console.kind}`)}`;
  }
  function maybeVerifyIdentity() {
    /* Runs on every log burst, so the cheap app status screens first: the executor's
     * getStatus() pages the journal and re-inspects the console tail, and that must
     * not happen ten times a second while the terminal is merely streaming logs.
     * The session guard means the expensive scan runs at most once per session. */
    const quick = currentStatus();
    if (busy || isResidentBusy() || bindingState?.verified || !quick.connected || quick.transport !== "ble" ||
        quick.inputPending || autoIdentitySession === quick.sessionId) return;
    const status = device.getStatus();
    if (status.console.kind !== "shell" || status.sessionId !== quick.sessionId) return;
    autoIdentitySession = status.sessionId;
    api.targetBinding("verify", { automatic: true }).catch(() => {
      // Missing IDs, mismatch, interrupted commands and login prompts never
      // authorize historical data, and are not automatically retried.
    });
  }
  function logsChanged() {
    if (observeTimer !== null) return;
    /* The log stream drives two things: unfinished executions have to be
     * re-inspected, and a shell prompt may start automatic identity verification.
     * Neither needs the console hint or the history rows, and while the panel is
     * closed those two are what make a tick expensive, so they are skipped. The
     * cadence stays at 100ms because verification must start as soon as a prompt
     * appears — a slower tick lets a run begin before the target is verified. */
    observeTimer = setTimeout(() => {
      observeTimer = null;
      if (device.needsObservation()) device.observe();
      if (opened) {
        refreshConsole();
        refreshHistory();
      }
      maybeVerifyIdentity();
    }, 100);
  }
  function clearConversation() {
    $("agentStatus").textContent = "";
    conversationUsage = emptyUsage();
    renderUsage();
    displayTranscript = [];
    restoredMessages = null;
    /* Leave sessionDeviceKey alone: it marks which device's stored session is
     * loaded, and a reconnect is exactly when this device's history should come
     * back. The explicit new-conversation action clears the record instead. */
    currentTask = null; recovery = null;
    device.reset();
    executionMode = device.mode;
    executionRows.clear();
    activity.reset();
    messages.replaceChildren();
    scrollToLatest();
    refreshMode();
  }
  function onEvent(event, expectedVersion) {
    if (version !== expectedVersion) return;

    if (event.type === 'task_checkpoint' && currentTask) {
      currentTask.checkpoint = event.checkpoint;
      scheduleTaskSave();
    }
    if (event.type === "model_retry_scheduled") {
      // Failed requests can carry billable usage even without visible output.
      if (event.usage) { conversationUsage = addUsage(conversationUsage, event.usage); renderUsage(); }
      $("agentStatus").textContent = text("modelRetryWait")
        .replace("{attempt}", event.attempt).replace("{max}", event.maxAttempts).replace("{seconds}", Math.ceil(event.delayMs / 1000));
    }
    if (event.type === "model_retry_start") $("agentStatus").textContent = text("modelRetrying")
      .replace("{attempt}", event.attempt).replace("{max}", event.maxAttempts);
    if (event.type === "model_retry_end" && event.success) $("agentStatus").textContent = text("thinking");
    if(event.type==='agent_start') $("agentSteer").disabled = $("agentFollowUp").disabled = false;
    if(event.type==='input_queue_changed') {
      $("agentQueue").textContent=event.items.map(item=>`${text(item.kind)}: ${item.text}`).join('\n');
      $("agentClearQueue").hidden=!event.items.length;
      syncQueueControls();
    }
    if(event.type==='queued_input_consumed') {
      addMessage('user',event.item.text);
      if(currentTask){currentTask.goal=(currentTask.goal+'\n'+event.item.text).slice(0,4000);persistTask();}
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      flushStream();
      if (event.message.usage) {
        conversationUsage = addUsage(conversationUsage, event.message.usage);
        renderUsage();
      }
      const said = (event.message.content || []).filter(part => part.type === "text").map(part => part.text).join("\n").trim();
      const process = (event.message.content || []).some(part => part.type === "toolCall");

      for (const [index, part] of (event.message.content || []).entries()) {
        if (part.type === "thinking" && !part.redacted && part.thinking) {
          if (!reasoningBlocks.has(index)) reasoningBlocks.set(index, activity.thinking());
          reasoningBlocks.get(index).update(part.thinking);
        }
      }
      if (said) {
        answer ??= addMessage("assistant", said);
        if (process) { answer.parentElement.querySelector("b").textContent = text("processNote"); activity.attach(answer.parentElement); }
        displayTranscript.push({ role: "assistant", text: said, ...(process ? {kind:"activity"} : {}) }); scheduleSessionSave();
      }
    }
    if (event.type === "message_start" && event.message.role === "assistant") {
      if (streamFrame) { cancelAnimationFrame(streamFrame); streamFrame = 0; }
      streamSource = "";
      answer = null;
      reasoningBlocks.clear();
    }
    if (event.type === "message_update" && ["thinking_delta", "thinking_end"].includes(event.assistantMessageEvent.type)) {
      const update = event.assistantMessageEvent;
      const index = update.contentIndex;
      const value = update.type === "thinking_delta" ? update.delta : update.content;
      if (value && !update.partial?.content?.[index]?.redacted) {
        if (!reasoningBlocks.has(index)) reasoningBlocks.set(index, activity.thinking());
        reasoningBlocks.get(index).update(value, update.type === "thinking_delta");
      }
    }
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      answer ??= addMessage("assistant");
      streamSource += event.assistantMessageEvent.delta;
      scheduleStream();
      if (currentTask) { currentTask.summary = (currentTask.summary + event.assistantMessageEvent.delta).slice(-4000); scheduleTaskSave(); }
    }
    if (event.type === "tool_execution_start") {
      const body = addMessage(event.toolName, text("working"));
      toolRows.set(event.toolCallId, body);
      if (["send_serial_input", "run_shell_command", "probe_device_profile", "probe_tools", "probe_download_tools", "download_to_target", "read_target_file"].includes(event.toolName)) activeInputRow = body;
    }
    if (event.type === "tool_execution_end") {
      let preview = event.result?.content?.filter((part) => part.type === "text").map((part) => part.text).join("\n") || "";
      if (!event.isError) {
        try {
          const value = JSON.parse(preview);
          if (event.toolName === "update_task_plan") {
            preview = formatPlan(value.steps);
            if (currentTask) { currentTask.plan = value.steps; persistTask(); refreshHistory(); }
          }
          if (event.toolName === 'get_task_checkpoint') preview = (value.observations || []).map(ref =>
            `${ref.id} · ${ref.availability} · ${ref.outcome}${ref.waitingFor ? ' · '+ref.waitingFor : ''}`).join('\n') ||
            (getLang().startsWith('zh') ? '没有待恢复的执行记录' : 'No pending execution references');
          if (event.toolName === "load_skill") {
            activeSkills.add(value.name);
            renderActiveContext();
            const skillKey = `skill-${value.name}`;
            const skillTitle = Object.prototype.hasOwnProperty.call(labels, skillKey) ? text(skillKey) : (value.title || value.name);
            preview = `${skillTitle}\n${text("skillLoaded")}`;
          }
          if (event.toolName === "load_tools") preview = `${text('toolsLoaded')}${value.groups.map(group=>group.name).join(', ')}\n${text('toolsNotExecuted')}`;
          if (event.toolName === "search_radxa_docs") {
            const meta = [
              value.matchedBoards?.length ? value.matchedBoards.join(", ") : "",
              Number.isInteger(value.totalMatches) ? `${value.results?.length || 0}/${value.totalMatches}` : "",
              value.revision ? String(value.revision).slice(0, 7) : "",
            ].filter(Boolean).join(" · ");
            preview = [
              [text(`docs-${value.source}`), meta].filter(Boolean).join(" · "),
              value.results?.length ? value.results.map(item => `${item.title}\n${item.url}`).join("\n\n") : text("noMatches"),
              ...(value.warnings || []), text("docsNavigation"),
            ].filter(Boolean).join("\n");
          }
          if (event.toolName === "read_web_page") preview = [value.title, value.url,
            Number.isInteger(value.offset) && `${text('readRange')}: ${value.offset}–${value.nextOffset} / ${value.totalCharacters}`,
            value.matchFound === false && text('noMatches'),
            value.text].filter(Boolean).join("\n");
          if (event.toolName === "search_serial_log") preview = [
            `${text('readRange')}: ${value.start}–${value.cursor} / ${value.latestCursor}`,
            value.truncated && text('missingHistory'), value.moreMatches && text('moreMatches'),
            value.matches?.length ? value.matches.map(m=>m.excerpt).join('\n…\n') : text('noMatches'),
          ].filter(Boolean).join('\n');
          if (event.toolName === "read_serial_log" || event.toolName === "wait_for_serial_output") preview = [
            value.waitStatus && text(`wait-${value.waitStatus}`), value.truncated && text('missingHistory'),
            value.hasMore && `${text('readRange')}: ${value.start}–${value.cursor} / ${value.latestCursor}`,
            value.text || text("noOutput"),
          ].filter(Boolean).join("\n");
          if (event.toolName === "send_serial_input") preview = text("delivered");
          if (event.toolName === "get_device_status") preview = [text(value.connected ? "connected" : "disconnected"), value.device, value.transport?.toUpperCase(), value.uart, text(`console-${value.console?.kind || "unknown"}`)].filter(Boolean).join(" · ");
          if (["inspect_serial_execution", "monitor_serial_execution"].includes(event.toolName)) preview = [
            value.executionStatus === "completed" && `Exit code: ${value.exitCode} · ${text("verificationNeeded")}`,
            value.delivery === "sent" ? text("delivered") : text("deliveryUnknown"),
            text(`observation-${value.observation}`), value.waitStatus && text(`wait-${value.waitStatus}`),
            value.evidenceTruncated && text("partialEvidence"), value.evidence,
          ].filter(Boolean).join("\n");
          /* A verification result leads with the verdict, because that is the
           * one thing on this row the model did not decide. The rest of the line
           * is what the verdict rests on, so an operator can check it without
           * opening the console. */
          if (event.toolName === "read_target_file") preview = [
            value.status && `status: ${value.status}`,
            value.reason,
            Number.isInteger(value.totalBytes) && `${value.from ?? 0}–${(value.from ?? 0) + (value.bytes ?? 0)} / ${value.totalBytes} B`,
            value.text,
          ].filter(Boolean).join("\n");
          if (event.toolName === "watch_serial_output") preview = [
            value.summary,
            value.evidence,
          ].filter(Boolean).join("\n");
          if (event.toolName === "probe_tools") preview = [
            value.available?.length && `available: ${value.available.join(", ")}`,
            value.missing?.length && `missing: ${value.missing.join(", ")}`,
            value.unobserved?.length && `unobserved: ${value.unobserved.join(", ")}`,
            value.note,
          ].filter(Boolean).join("\n");
          if (event.toolName === "remember_target_note") preview = [value.text, value.evidence].filter(Boolean).join("\n");
          if (event.toolName === "get_accessory_diagnostics") preview = (value.lines || []).join("\n") || text("noOutput");
          if (event.toolName === "wifi_scan") preview = (value.networks || []).map((n) => `${n.ssid || "(hidden)"} · ${n.rssi ?? "?"} dBm`).join("\n") || text("noOutput");
          if (["set_uart_config", "set_wifi", "set_webdav"].includes(event.toolName)) preview = [
            value.settled ? (value.applied ? "applied" : "not applied") : "pending",
            value.reply || value.status || value.note,
          ].filter(Boolean).join("\n");
          if (["verify_target_file", "verify_target_service"].includes(event.toolName)) {
            const checked = value.checks || {};
            preview = [
              `${text(`verify-${value.status}`)} · ${value.subject ?? value.path ?? ""}`,
              value.reason,
              value.status === "observed" && text("verifyObservedNote"),
              value.status === "indeterminate" && text("verifyIndeterminateNote"),
              value.expectedBytes !== undefined && value.expectedBytes !== null
                ? `bytes: ${value.bytes ?? "?"} / ${value.expectedBytes} (${checked.bytes || "not checked"})` : null,
              value.expectedSha256 ? `sha256: ${checked.sha256 === "match" ? "match" : checked.sha256 || "not checked"}` : null,
              value.observed?.active ? `ActiveState=${value.observed.active}${value.observed.sub ? ` (${value.observed.sub})` : ""}` : null,
              value.observed?.count !== undefined ? `matched processes: ${value.observed.count}` : null,
              value.observed?.listening !== undefined ? `listening: ${value.observed.listening}` : null,
              value.evidence?.length ? value.evidence.slice(-5).join("\n") : null,
            ].filter(Boolean).join("\n");
          }
        } catch { /* Tool errors can be plain text. */ }
      }
      const body = toolRows.get(event.toolCallId) || addMessage(event.toolName);
      if (!body.dataset.execution && !body.dataset.download && !body.dataset.choice) {
        // Keep tool output as text, including anything revealed by the disclosure.
        if (preview.length <= 2000) {
          body.textContent = preview;
        } else {
          const lineBreak = preview.lastIndexOf("\n", 1999);
          let end = lineBreak >= 1800 ? lineBreak + 1 : 2000;
          if (/[\uD800-\uDBFF]/.test(preview.charAt(end - 1))) end--;
          body.textContent = preview.slice(0, end);
          const more = document.createElement("details");
          more.className = "agent-output-more";
          const summary = document.createElement("summary");
          summary.textContent = text("moreOutput");
          more.append(summary, document.createTextNode(preview.slice(end)));
          body.append(more);
        }
      }
      if (event.isError) activity.reveal(body, {error:true});
      /* The result text replaced the "working" placeholder in a row that is
       * already on screen: nothing else would move the view to it. */
      keepBottom();
      toolRows.delete(event.toolCallId);
      if (["send_serial_input", "run_shell_command", "probe_device_profile", "probe_tools", "probe_download_tools", "download_to_target", "read_target_file"].includes(event.toolName)) activeInputRow = null;
    }
  }
  /* The notice belongs to the device it was produced for: refreshing the panel
   * (which happens on every task event) must not wipe it, but switching to
   * another device must not keep showing it either. */
  let policyNotice = { key: null, text: "" };
  function renderPolicyNotice() {
    $("agentPolicyStatus").textContent = policyNotice.key === deviceKeyOf() ? policyNotice.text : "";
  }
  function refreshPolicy() {
    const policy = policyStore.get(deviceKeyOf());
    $("agentPolicyAsk").value = formatPolicyList(policy.alwaysAsk);
    $("agentPolicyAllow").value = formatPolicyList(policy.allow);
    renderPolicyNotice();
  }
  $("agentPolicySave").addEventListener("click", () => {
    try {
      policyStore.save(deviceKeyOf(), {
        alwaysAsk: parsePolicyList($("agentPolicyAsk").value),
        allow: parsePolicyList($("agentPolicyAllow").value),
      });
      policyNotice = { key: deviceKeyOf(), text: text("policySaved") };
    } catch (error) {
      policyNotice = { key: deviceKeyOf(), text: error.message };
      renderPolicyNotice();
      return;
    }
    historySignature = ""; refreshHistory();
    renderPolicyNotice();
  });

  $("agentExport").addEventListener("click", () => {
    const status = device.getStatus();
    const key = deviceIdentity(status);
    const report = buildTaskReport({
      lang: getLang(), device: key || status.device || "",
      task: currentTask, tasks: taskStore.list(key), records: device.getRecords(), notes: noteStore.list(key),
    });
    const url = URL.createObjectURL(new Blob([report], { type: "text/markdown" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `linkr-agent-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  async function approveAccessoryTool(id, tool, command, signal) {
    const body = toolRows.get(id) || addMessage(tool);
    body.textContent = "";
    const approval = requestAccessoryApproval({ container: body, command, lang: getLang(), signal });
    activity.reveal(body);
    await approval;
    signal?.throwIfAborted();
  }

  $("agentForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const question = $("agentQuestion").value.trim();
    if (busy || isResidentBusy() || !question) return;
    const config = settings.getConfig();
    if (!config) {
      openSettings();
      return;
    }
    let taskId;
    try { taskId = randomUuid(); } catch {
      $("agentStatus").textContent = text("noSecureRandom");
      return;
    }
    const restored = recovery; recovery = null;
    currentTask = {id:taskId,deviceKey:deviceIdentity(device.getStatus()),goal:question,summary:"",status:"running",executions:[],checkpoint:restored?.checkpoint};
    persistTask();
    setBusy(true);
    $("agentQuestion").value = "";
    resizeQuestion();
    const runVersion = version;
    try {
      activeSkills.clear();
      renderActiveContext();
      if (boardPrompt === null && readBoardPrompt) {
        const revision = boardPromptRevision;
        try {
          const value = await readBoardPrompt();
          if (version !== runVersion) return;
          if (revision === boardPromptRevision) boardPrompt = String(value ?? "").trim();
        } catch {
          // Keep the assistant usable and retry a transient read next turn.
          if (version !== runVersion) return;
        }
        renderActiveContext();
      }
      // Only explicitly saved configuration is used for model requests.
      const nextFingerprint = JSON.stringify(config);
      if (!runner || fingerprint !== nextFingerprint) {
        runner = await createSerialAgent({ config, device, foreground: true,
          /* Accessory changes go through the same tool row: the card asks for
           * one explicit approval and the executed command is then shown as
           * evidence by the generic tool-result path. */
          accessory: accessory && {
            capability: () => accessory.capability(),
            diagnostics: ({signal}) => accessory.diagnostics({signal}),
            scan: async ({id, signal}) => {
              await approveAccessoryTool(id, "wifi_scan", "@w scan", signal);
              return accessory.scan({signal});
            },
            change: async ({id, action, args, signal}) => {
              const capability = accessory.capability();
              if (!capability.available) throw new Error(capability.reason);
              const command = accessory.command(action, args);
              await approveAccessoryTool(id, `accessory_${action}`, command, signal);
              return accessory.execute({ action, args, command, signal });
            },
          },
          requestUserInput: async ({id, signal, ...question}) => {
            const body = toolRows.get(id) || addMessage("ask_user");
            body.dataset.choice = "true";
            $("agentStatus").textContent = text("ask_user");
            awaitingChoice = true; peekWhileChoosing = false;
            dialog.classList.add("agent-awaiting-choice");
            syncLayout();
            const pending = requestAgentChoice({container: body, ...question, signal, lang: getLang(),
              onSettled: entry => {
                if (entry.status === "cancelled") return;
                displayTranscript.push(entry);
                scheduleSessionSave();
              },
            });
            requestAnimationFrame(() => {
              if (awaitingChoice && body.isConnected) {
                messages.scrollTop += body.parentElement.getBoundingClientRect().top - messages.getBoundingClientRect().top;
              }
            });
            try { return await pending; }
            finally {
              awaitingChoice = false; dialog.classList.remove("agent-awaiting-choice");
              syncLayout();
              if (busy && !signal?.aborted) $("agentStatus").textContent = text("thinking");
            }
          },
          restoredMessages,
          notes: {
            remember: async ({text: noteText, evidence, signal}) => {
              signal?.throwIfAborted();
              const stored = noteStore.add(deviceIdentity(device.getStatus()), { text: noteText, evidence });
              historySignature = ""; refreshHistory();
              return stored;
            },
          },
          computerDownload: ({id,args,signal}) => {
            const body = toolRows.get(id) || addMessage("download_to_computer");
            body.textContent = ""; body.dataset.download = "computer";
            return requestComputerDownload({container:body,args,signal,lang:getLang()});
          },
          onEvent: (event) => onEvent(event, eventVersion) });
        fingerprint = nextFingerprint;
      }
      if (version !== runVersion) { runner?.abort(); runner = null; return; }
      eventVersion = runVersion;
      addMessage("user", question);
      displayTranscript.push({ role: "user", text: question });
      scheduleSessionSave();
      const outcome = await runner.prompt(question, { recovery: restored, customInstructions: boardPrompt ?? "" });
      if (currentTask?.status === "running") currentTask.status = outcome.limitReached || outcome.unresolvedExecutions || currentTask.plan?.some(s=>s.status!=='completed') ? "interrupted" : "answered";
    } catch (error) {
      if (currentTask?.status === "running") currentTask.status = "failed";
      if (version === runVersion) {
        addMessage("assistant", `${text("error")}${error.message}`);
        // A browser-side failure has a different fix from a model-side error.
        if (isEndpointUnreachable(error)) addMessage("assistant", text("endpointUnreachable"));
      }
    } finally {
      if (currentTask && runner?.checkpoint) currentTask.checkpoint = runner.checkpoint();
      persistTask();
      setBusy(false);
    }
  });
  $("agentQuestion").addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.altKey && !event.shiftKey) {
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat) {
        if (busy) queueInput(event.ctrlKey || event.metaKey ? 'steer' : 'followUp');
        else $("agentForm").requestSubmit();
      }
    }
  });
  function resizeQuestion() {
    const input = $("agentQuestion");
    input.style.height = "44px";
    input.style.height = `${Math.min(100, Math.max(44, input.scrollHeight + 2))}px`;
    syncQueueControls();
  }
  $("agentQuestion").addEventListener("input", resizeQuestion);
  function queueInput(kind) {
    const input=$("agentQuestion");
    if(!input.value.trim()) return;
    try {
      if(!runner || !busy) throw new Error(text('stopped'));
      runner.enqueue(input.value,kind); input.value=''; resizeQuestion();
    } catch(error) { $("agentStatus").textContent=error.message; }
  }
  $("agentSteer").addEventListener('click',()=>queueInput('steer'));
  $("agentFollowUp").addEventListener('click',()=>queueInput('followUp'));
  $("agentClearQueue").addEventListener('click',()=>runner?.clearQueue());
  // Capture before xterm so the focus shortcut never becomes target UART input.
  document.addEventListener("keydown", (event) => {
    // Modal editors own their keyboard focus until they are dismissed.
    if (event.target?.closest?.("dialog[open]")) return;
    if (event.isComposing || event.keyCode === 229 || event.altKey || !event.shiftKey || !(event.ctrlKey || event.metaKey) || event.code !== "KeyK") return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.repeat) return;
    void (async () => {
      if (!opened) await openPanel();
      if (opened) { showModePicker(false); $("agentQuestion").focus(); }
    })();
  }, true);
  $("agentStop").addEventListener("click", () => {
    if (isResidentBusy()) {
      resident.cancelAll();
      refreshActivity();
    } else stop("stopped");
  });
  function positionModePicker() {
    if (modePicker.hidden) return;
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop || 0;
    const left = viewport?.offsetLeft || 0;
    const height = viewport?.height || window.innerHeight;
    const width = viewport?.width || window.innerWidth;
    const anchor = modeButton.getBoundingClientRect();
    const gap = 8;
    /* The picker must never cover the composer. It is dismissed by tapping
     * outside, so a picker that overlaps the question input swallows that tap
     * as a mode selection — including Full Auto, which sends serial input
     * without confirmation. Stop the list above the composer instead. */
    const composer = $("agentQuestion")?.getBoundingClientRect();
    const floor = top + height - gap;
    const ceiling = composer && composer.top > top + gap ? Math.min(floor, composer.top - gap) : floor;
    const spaceBelow = ceiling - (anchor.bottom + 6);
    const spaceAbove = anchor.top - 6 - (top + gap);
    const placeAbove = spaceAbove > spaceBelow;
    /* The box never crosses the ceiling above (the composer) nor the visual
     * viewport top, whatever the two gaps are; it just scrolls when it is
     * small. The floor only applies while that stays inside the budget. */
    const budget = Math.max(0, ceiling - (top + gap));
    const room = Math.max(0, placeAbove ? spaceAbove : spaceBelow);
    const available = Math.min(Math.max(MODE_PICKER_MIN_HEIGHT, room), budget);
    // Keep the picker inside the assistant's content edges in split view and
    // let phone-sized panes use the full line for the mode descriptions.
    const pane = dialog.getBoundingClientRect();
    const gutter = parseFloat(getComputedStyle(dialog).getPropertyValue("--agent-gutter")) || gap;
    const right = Math.min(left + width - gap, pane.right - dialog.clientLeft - gutter);
    const pickerWidth = Math.min(400, dialog.clientWidth - 2 * gutter, width - 2 * gap);
    modePicker.style.width = `${pickerWidth}px`;
    modePicker.style.maxHeight = `${available}px`;
    const box = modePicker.getBoundingClientRect();
    modePicker.style.left = `${Math.max(left + gap, Math.min(anchor.left, right - box.width))}px`;
    modePicker.style.top = placeAbove
      ? `${Math.max(top + gap, anchor.top - 6 - box.height)}px`
      : `${Math.min(anchor.bottom + 6, ceiling - box.height)}px`;
  }
  function showModePicker(show, restoreFocus = false) {
    modePicker.hidden = !show;
    modeButton.setAttribute("aria-expanded", String(show));
    if (show) {
      positionModePicker();
      modeOptions.find((option) => option.checked)?.focus({ preventScroll: true });
    } else if (restoreFocus) modeButton.focus({ preventScroll: true });
  }
  modeButton.addEventListener("click", () => showModePicker(modePicker.hidden));
  $("agentModeClose").addEventListener("click", () => showModePicker(false, true));
  for (const option of modeOptions) {
    option.addEventListener("click", () => {
      if (option.value !== executionMode || option.value === "full-auto") {
        if (option.value !== executionMode) stop("modeChanged", { preserveConversation: true });
        device.setMode(option.value);
        executionMode = device.mode;
        refreshLang();
        if (executionMode === "full-auto") startCountdown();
      }
      showModePicker(false, true);
    });
  }
  modePicker.addEventListener("keydown", (event) => {
    const index = modeOptions.indexOf(document.activeElement);
    if (index < 0) return;
    let next = index;
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (event.key === "ArrowDown" || event.key === "ArrowRight") next = Math.min(modeOptions.length - 1, index + 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = modeOptions.length - 1;
    else if (event.key === "Enter") { event.preventDefault(); modeOptions[index].click(); return; }
    else return;
    // Navigation previews another gear; only Enter/Space or a tap engages it.
    event.preventDefault();
    modeOptions[next].focus({ preventScroll: true });
    modeOptions[next].closest("label").scrollIntoView({ block: "nearest" });
  });
  document.addEventListener("pointerdown", (event) => {
    if (!modePicker.hidden && !modePicker.contains(event.target) && !modeButton.contains(event.target)) showModePicker(false);
  });
  document.addEventListener("focusin", (event) => {
    if (!modePicker.hidden && !modePicker.contains(event.target) && !modeButton.contains(event.target)) showModePicker(false);
  });
  $("agentNew").addEventListener("click", () => {
    stop(undefined, { preserveConversation: false });
    clearConversation();
    clearCurrentSession();
  });
  function closePanel() {
    if (!opened) return;
    /* stop() aborts an automatic identity check; re-arm it, or a panel closed
     * mid-verify would lose the check for the rest of the connection. Manual
     * binding actions are not re-armed: the user runs those deliberately. */
    const autoVerifyAborted = bindingController !== null && bindingAutomatic;
    stop("stopped", { preserveResidentIndicator: true });
    if (autoVerifyAborted) autoIdentitySession = null;
    showModePicker(false);
    opened = false;
    viewMode = defaultViewMode();
    viewModeExplicit = false;
    dialog.hidden = true;
    terminalPeek.hidden = true;
    document.documentElement.classList.remove("agent-mode", "agent-keyboard-chat", "agent-keyboard-terminal");
    onClose?.();
    button.setAttribute("aria-pressed", "false");
    refreshLang();
    button.focus({ preventScroll: true });
    onLayout?.();
  }
  function syncLayout(options = {}) {
    if (options.keyboardOpen !== undefined) keyboardOpen = options.keyboardOpen;
    if (layoutRaf) return;
    layoutRaf = requestAnimationFrame(() => {
      layoutRaf = 0;
      if (!opened) return;
      const active = document.activeElement;
      if (terminal.contains(active)) editingAgent = false;
      else if (dialog.contains(active) && active.matches("input:not([type=radio]), textarea")) editingAgent = true;
      // A required choice needs the same room as editing on a phone. The peek
      // remains available; the ordinary terminal split returns after answering.
      /* "Narrow" is a property of the window, not of the space the sidebar left
       * behind: a desktop window with the settings panel open is cramped, but it
       * still gets the same two panes it always had. */
      const narrow = window.innerWidth < 960;
      const columns = workspace.clientWidth >= 960;
      /* The toggle means one thing at every width: the assistant alone on screen,
       * or the terminal beside/above it. Which split that is depends on the room
       * the window has, not on the choice itself. */
      /* Until the person picks a view, the window decides: rotating a tablet must
       * not strand the assistant alone on a wide screen (or hide the terminal on a
       * narrow one). Once they pick, their choice wins for the rest of the session. */
      if (!viewModeExplicit) viewMode = defaultViewMode();
      const split = viewMode === "split";
      const choiceFocus = awaitingChoice && narrow && !peekWhileChoosing;
      /* Only the split has a terminal pane to collapse: the assistant alone is
       * already the roomiest layout, so the keyboard must not shorten it. */
      const collapsed = split && ((keyboardOpen && editingAgent) || choiceFocus);
      const root = document.documentElement;
      root.style.setProperty("--agent-viewport-top", `${window.visualViewport?.offsetTop || 0}px`);
      root.classList.toggle("agent-keyboard-chat", collapsed);
      root.classList.toggle("agent-keyboard-terminal", keyboardOpen && !editingAgent);
      terminalPeek.hidden = !collapsed;
      workspace.dataset.agentLayout = !split ? "agent" : columns ? "columns" : "rows";
      viewToggle.setAttribute("aria-pressed", String(split));
      const viewLabel = text(split ? "viewFull" : "viewSplit");
      viewToggle.setAttribute("aria-label", viewLabel);
      viewToggle.title = viewLabel;
      dialog.classList.toggle("agent-tight", dialog.clientHeight < 260);
      dialog.classList.toggle("agent-narrow", dialog.clientWidth < 520);
      positionModePicker();
      /* A layout change moves the composer and the transcript height with it. */
      keepBottom();
      onLayout?.();
    });
  }
  async function openPanel() {
    if (opening) return;
    if (opened) { closePanel(); return; }
    opening = true;
    opened = true;
    try {
      await onOpen?.();
      if (!opened) return;
      dialog.hidden = false;
      document.documentElement.classList.add("agent-mode");
      button.setAttribute("aria-pressed", "true");
      refreshLang();
      syncLayout();
      /* Bytes may have arrived while the panel was closed and only the slow tick
       * was running: catch up once on entry so nothing is shown stale. */
      device.observe();
      refreshConsole();
      refreshHistory();
      // Bring back this device's conversation, if any, before the user types.
      syncSession();
      // Do not summon the keyboard on entry; both panes should be visible.
      $("agentClose").focus({ preventScroll: true });
    } catch (error) {
      const message = `${text("error")}${error?.message || ""}`;
      closePanel();
      if (onError) onError(message);
      else addMessage("assistant", message);
    } finally { opening = false; }
  }
  $("agentClose").addEventListener("click", closePanel);
  $("agentSettingsButton").addEventListener("click", openSettings);
  viewToggle.addEventListener("click", () => {
    viewMode = viewMode === "split" ? "agent" : "split";
    viewModeExplicit = true;
    /* The terminal pane is display:none in the full-height layout, so focus
     * cannot stay inside it: hand it to the composer the user will type in. */
    if (viewMode === "agent" && terminal.contains(document.activeElement)) {
      $("agentQuestion").focus({ preventScroll: true });
    }
    syncLayout();
  });
  terminalPeek.addEventListener("click", () => { peekWhileChoosing = awaitingChoice; editingAgent = false; focusTerminal(); syncLayout(); });
  // Mobile app switches must cancel active work, but an idle conversation should
  // still match the visible history when the user returns with more information.
  document.addEventListener("visibilitychange", () => { if (document.hidden && busy) stop("stopped"); });
  // Escape in xterm remains a UART key. Escape within the assistant exits it.
  dialog.addEventListener("keydown", (event) => {
    // Escape belongs to the IME while the user is choosing/cancelling a candidate.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (!modePicker.hidden) { event.stopPropagation(); showModePicker(false, true); }
      else { event.stopPropagation(); closePanel(); }
    }
  });
  document.addEventListener("focusin", () => syncLayout());
  window.visualViewport?.addEventListener("resize", () => syncLayout());
  window.visualViewport?.addEventListener("scroll", () => syncLayout());
  window.addEventListener("resize", () => syncLayout());
  if (globalThis.ResizeObserver) {
    const observer = new ResizeObserver(() => syncLayout());
    observer.observe(workspace);
    observer.observe(dialog);
  }
  button.addEventListener("click", openPanel);
  refreshLang();
  const api = {
    async targetBinding(action, { automatic = false } = {}) {
      if (busy || isResidentBusy()) throw new Error("Agent is running; stop it first.");
      const initial = getStatus();
      if (!initial.connected || initial.transport !== "ble") throw new Error("Connect Bee over BLE to manage its Flash binding.");
      const session = initial.sessionId;
      let identityRevision = null;
      const check = () => { bindingController?.signal.throwIfAborted(); if (getStatus().sessionId !== session || !getStatus().connected) throw new Error("Connection changed; verify binding again."); if (identityRevision !== null && getStatus().inputRevision !== identityRevision) throw new Error("Terminal input changed; verify target identity again."); };
      stop(undefined, {preserveConversation:false});
      currentTask = null; device.forgetProfile();
      const controller = bindingController = new AbortController();
      bindingAutomatic = automatic;
      const timer = setTimeout(() => controller.abort(), 35000);
      setBusy(true);
      try {
        const savedId = bindingReply(await bindingControl("@linkr target?"));
        check(); bindingState = {targetId:savedId,verified:false}; rememberedProfile = null;
        if (automatic && !savedId) return {status:"unbound",targetId:null};
        if (action === "clear") {
          const cleared = bindingReply(await bindingControl("@linkr target clear")); check();
          if (cleared !== null) throw new Error("Bee did not confirm removal.");
          bindingState = null;
          return {status:"cleared",targetId:null};
        }
        const marker = `LINKR_ID_${randomUuid().replaceAll("-", "")}`;
        const candidate = randomUuid();
        const command = targetIdentityCommand(action, candidate, marker);
        if (automatic && getStatus().inputRevision !== initial.inputRevision) throw new Error("Terminal changed before identity verification.");
        const record = await device.execute({text:command,appendEnter:true,trackExit:true}, controller.signal,
          {userApproved:true, hideTerminalEcho:action === "verify"});
        const observed = await monitorSerialExecution({inspect:()=>device.inspectExecution(record.id),signal:controller.signal,check,timeoutMs:30000});
        if (observed.waitStatus === "awaiting-input" || observed.observation === "interrupted") {
          const error = new Error("Complete sudo in the terminal, then bind again to verify the ID.");
          error.code = "TARGET_SUDO_INPUT";
          throw error;
        }
        const targetPath = observedTargetPath(observed, marker);
        const targetId = observedTargetId(observed, marker); identityRevision = observed.sentRevision; check();
        if (action === "regenerate" && targetId !== candidate) throw new Error("Target did not confirm the newly generated UUID; Bee binding was not changed.");
        if (action === "verify" && savedId !== targetId) {
          bindingState = {targetId:savedId,observedId:targetId,verified:false};
          return {...bindingState,status:"mismatch",targetPath};
        }
        if (action !== "verify") {
          const persisted = bindingReply(await bindingControl(`@linkr target=${targetId}`)); check();
          if (persisted !== targetId) throw new Error("Target ID exists, but Bee Flash save was not confirmed. Verify before retrying.");
        }
        bindingState = {targetId,verified:true};
        try {
          const profile = JSON.parse(localStorage.getItem(`linkr-target-profile:${targetId}`));
          rememberedProfile = profile ? {profile,historical:true} : null;
        } catch { rememberedProfile = null; }
        return {...bindingState,status:"verified",targetPath};
      } finally { bindingController = null; bindingAutomatic = false; clearTimeout(timer); setBusy(false); refreshHistory(); }
    },
    boardPromptChanged: invalidateBoardPrompt,
    /* A changed configuration means a different model and a fresh context. */
    settingsChanged() {
      stop(undefined, { preserveConversation: false });
      clearCurrentSession();
    },
    refreshLang,
    logsChanged,
    syncLayout,
    isOpen: () => opened,
    /* The MCP server executes through the assistant's serial gate: one executor
     * owns the device session, approvals and evidence, so an external client
     * can never open a second write path to the UART. */
    getDevice: () => device,
    /* Read-only view of the user's per-target command policy. A resident task
     * executes through this same executor, so its device wrapper reads the
     * always-ask list here; the resident agent never writes the policy. */
    getCommandPolicy: () => policyStore.get(deviceKeyOf()),
    isBusy: () => busy,
    residentChanged() { refreshActivity(); refreshHistory(); },
    hasInputFocus: () => opened && dialog.contains(document.activeElement) && document.activeElement.matches("input:not([type=radio]), textarea"),
    logsCleared() { stop("stopped", { preserveConversation: false }); clearConversation(); refreshConsole(); },
    connectionChanged(connected) {
      const wasFullAuto = device.mode === "full-auto";
      bindingState = null; rememberedProfile = null;
      autoIdentitySession = null;
      stop("changed", { preserveConversation: false });
      if (connected) clearConversation();
      else device.observe();
      refreshConsole(); refreshHistory();
      if (connected && wasFullAuto) {
        const notice = document.createElement("p");
        notice.className = "agent-note";
        notice.dataset.ai = "fullAutoReconnected";
        notice.textContent = text("fullAutoReconnected");
        messages.append(notice);
      }
      if (connected) logsChanged();
    },
  };
  return api;
}
