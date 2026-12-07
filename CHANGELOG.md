# Changelog

All notable changes to 7Shell are documented in this file. The format is
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.2] - 2026-12-08

### English

The closeout release. Three defects the plans had stopped describing are fixed: the delete-mode
setting said a file went to the trash while the delete path never read it, a desktop handed to a
browser fed the same terminal's ZMODEM detector from both hosts, and the desktop Docker window's
image page could not push, tag, prune or load while the flat view had done all four for months.
Alongside them the remainder of phase six lands — the editor becomes CodeMirror in a window of its
own, the file browser grows an icon view, the terminal window holds several shells as tabs, the
trash searches and acts in batches, the system panel narrows what it reads — and the desktop learns
to answer a narrow window, to name a sans face it actually ships, and to draw every palette's
swatch on the dark card.

#### Added

- A delete in the file browser lands in the machine's freedesktop trash when the setting says
  trash: the store is the one judge, an SFTP browser is the only door that can offer it, and a path
  that could not be moved is named in the refusal rather than quietly deleted. The menu and the
  question speak both modes, and the destructive tone is kept for the one that cannot be undone
  (3f6f453d, 067985df).
- The file browser draws its listing as a grid of icons beside the list, from the same sticker
  language the desktop icons wear, remembers the choice per session, and keeps selection, marquee
  and keyboard behaviour identical in both views (2ddfc3fb). A footer under the listing says how many
  rows are chosen and offers the two verbs that matter (b7143e4f).
- A directory's own menu offers a terminal where you stand: an existing shell is reused and told to
  change directory, and a session with none gets one opened for it (59cc2eff).
- The editor is CodeMirror 6: line numbers, syntax highlighting per language, the find panel on
  Mod+F and a save on Mod+S, wrapping and whitespace switches, a size of its own, and a read-only
  mode for files too large to edit comfortably. It opens as a window on the desktop with a tab per
  file, and stays a dialog in the application (2bfe7964, 90860968, 92a9cd60, 0f952049, 888dd030).
- A text read now carries the file's version and a save can refuse a stale one: the read answers a
  stamp the write sends back, and a mismatch is `FILE-MODIFIED-SINCE-READ` with three ways out —
  overwrite, save beside it, or re-read and merge (a0508682).
- One terminal window holds a shell per tab: the terminal door reuses the window it opened instead
  of making a new one, each tab keeps its own PTY alive across a switch, and the window closes only
  with its last tab (2f27d07d).
- The trash searches by name and original path, selects several rows the way every file manager
  does, restores them one by one and removes them behind one question — with an acknowledgement per
  path, never one for the batch (c46be8e4).
- The notification centre hears about services and forwards: a verb that ran, naming the unit or the
  bound address, each with a jump to the window it belongs to (40b45d33).
- The system panel narrows what it reads: a keyword over the services table with a not-running
  count, and a journal read narrowed by unit and level on the far side, judged against a whitelist
  before the command is built (ed92fa7d, a8ac9ce8). The process page takes several rows and ends
  them one question at a time, stopping at the first refusal and summing the failures (1dc475f6).
  The report's third chart draws the network's two directions on the same scale as the other two
  (d67377a6).
- The desktop Docker window's image page gains the writes the flat view already had: push, tag,
  prune quoted against the reclaimable total, an archive to load and a registry sign-in
  (c7c58c54). A network row opens its own drawer with the containers attached (d35c8723); a volume
  row says who mounts it and jumps there (91a890e0); every failure strip offers the step that
  failed last, reads retried in place and writes back to their question (25a3ac52); Mod+K jumps
  anywhere in the Docker window (3941aaca); and a Compose start shows what it is doing (bf50bb77).
- Inter and JetBrains Mono travel in the bundle, subset to latin and latin-ext, with the CJK faces
  the stacks were missing named after them — the sans face the stylesheet had always named first is
  now a file the build ships (ddccd50b).
- Every palette's swatch has a face for the dark card, chosen from each palette's own dark primary
  rather than from taste: the previous tints measured 1.04–1.37:1 there, and three of them were
  within 0.04 OKLab distance of each other (1f9c84b4).
- The desktop answers a narrow window: the desk re-stacks on one breakpoint, the system panel folds
  its tabs and floors its tables, the Docker page folds its rail and its toolbar, and the three
  desktop windows ask their own width through container queries (66a05ef8, d8a39be9, a83c1a7e,
  12fb479d, 00093410, 0c7bb000).
- A taskbar cell answers a right-click with the window's verbs, the desk takes a rectangle so
  several icons can be chosen at once — with Shift for a second frame from a file door and
  Ctrl/Mod for adding to a choice — and the shortcuts the desktop listens for are a table the help
  overlay reads rather than a list somebody retypes (25891333, 3aaf36fa, eb3df035). Every notice
  that has a window to point at now points at it; the two that do not are recorded with the reason
  (cd75013e). The desktop icons' labels carry a plate measured at 5.33:1 against white rather than
  the 95% they wore (6a07d958).
- A directory's file door opens one window unless Shift asks for a second, and a shortcut opens one
  window per path, so pressing the same door twice raises what is there instead of paying for
  another browser handle (dcc49591).
- The Linux desktop workbench has the documentation it never had: a section in `architecture.md`
  for the embedded browser host (including the `Host`/`Origin` check it does not inherit), a page
  in the guide, and rows in both READMEs (bd37cee7, 5860ac88, 3e00d9fd).
- The terminal's find bar carries stable hooks (`data-terminal-find` on the bar,
  `data-terminal-find-input` on the field) beside its aria label, the way the file panel's search
  fields already do — a driver or a diagnosis can now name the bar itself instead of landing on
  another panel's search field, and a suite pins that Shift+PageUp and friends reach xterm's own
  scrolling rather than being swallowed on the way (a4a8939c).

#### Fixed

- Non-terminal work stops piling onto an open terminal's connection once its channel budget is
  low: container commands and generic file browsers check for two free slots before borrowing and
  otherwise take a carrier from the peer's pool, which can grow past the terminal connection's
  hard ceiling. An explicitly terminal-bound file browser still rides its terminal (b0225a28,
  21e6ecb8).
- The container list answers a health-column rename in both directions: `.Health` refused by a
  Docker v29 engine falls back to `.HealthStatus` once and remembers it, and an older engine that
  refuses `.HealthStatus` falls back to `.Health` and forgets the rename — each path retries at most
  once, and the two refusal shapes are told apart by their field boundaries so neither is mistaken
  for the other (95637ffc). A namespace switch reprobes the column rather than carrying the old
  engine's answer over.
- A channel-budget refusal on the Docker volumes page now shows its arithmetic and the way out:
  the dedicated sentence names held/limit and says to close some log streams or terminals, with the
  budget's own detail kept beside it — the generic "session slots are in use" line had said neither
  how full the connection was nor what to do (304a6633).
- The last death window in the follow-stream watchdog is closed: a client that dies after A starts
  its child but before the PID reaches B no longer leaves a PPID-1 orphan. A's template now holds
  the child at a starting-line gate — it prints the marker, blocks on `read -r gate` on the exec
  channel's own stdin, and only proceeds to `wait` once the client releases it. The client writes
  the PID to B first, then one newline gate byte to A; if it dies before that write, A's gate read
  hits EOF and kills its own child, and if it dies after the PID write B kills by PID and A's gate
  EOF kills too. The gate is on stdin, never on the inner command's stdout, so a followed log line
  that looks like a gate byte cannot be consumed and the gate byte cannot eat stream bytes. Two new
  in-process process labs kill the client in each half of the window and assert no orphan and both
  budget slots freed; a red probe with the gate removed fails with an orphan, green with it back.
  Data delivery and every earlier death shape stay intact (1b033138, 7268d28f).
- The monitor panel no longer wears a red banner while a container shell is the tab on screen.
  Opening a shell in a container lays an ordinary terminal tab over the desk's own session, and
  the monitor followed it: its handle is a container exec channel, the backend refuses a sample
  on it with `APP-UNSUPPORTED`, and the panel drew the refusal as if something were broken. The
  handle now says what it is — `openHandle` marks every tab it creates as riding an exec channel —
  so the monitor's target neither follows that tab nor picks the channel up as the session's
  terminal: the panel goes to the same quiet state a local shell gets, and no command is sent to
  a handle that will only refuse (32d4cc2a).
- A follow stream's far-side process now dies with its client on every death shape, not just its
  channel. The awaited EOF and Close freed the session slot but could not reach a quiet engine's
  `docker events`, which survived a hard-killed host reparented to PID 1 for hours — one orphan per
  lifetime, counted on the real server. An earlier single-channel wrapper was proven unusable: this
  client's exec channels have stdin at EOF the moment they open, so the wrapper killed its child at
  once and the stream produced zero bytes. The three follows — the engine's events, log follows
  (including the compose dialect) and file tails — now open **two** channels on one connection:
  A runs the inner command under one constant that prints the child PID on a random-token marker
  line, and B is an always-open sentinel that reads that PID — written synchronously by the client
  as its one message — and kills it when its stdin ends. B's end arrives on a polite Close, a client
  SIGKILL, a TCP RST or sshd's death, so the kill lands on all four. Both slots are taken atomically
  and released together (a new `Sentinel` holder and paired ledger), the `Events` yield gives up the
  whole pair, and only the marker line is consumed from the stream — a decoy marker in real output is
  forwarded untouched. Templates are constants escaped through one tested helper and kill by PID
  only; transfers, captures, pty execs and tunnels stay bare. Live on the host: 120 bytes of real
  log output intact, a hard-kill orphan delta of zero against the five-process baseline, and both
  slots released on graceful stop (f1ea8305).
- Clicking the notification centre's container-task notice opens the Docker manager on its images
  page instead of its overview: the task a stream end reports is a pull or push, and that is the
  page the manager draws it on — the manager's start page was one missing prop away from being
  askable. A yielded stream end (the events stream giving its channel up so another can run) is no
  longer announced as a finished task at all; it says what happened and promises no jump, the way
  the power and browser notices already keep quiet about windows (d9b2663e).
- The Linux desktop's vitals column and the monitor panel no longer own a timer each on the same
  connection. Both ran a 2000 ms sampler against a backend that holds a connection to one sample
  at a time, so the timer that lost the race was refused `APP-BUSY` on every interval — the desk
  read real numbers while the panel beside it drew dashes and a red banner for as long as both
  were open. The column is now a viewer of the monitor store's refcounted poll: one owner, one
  sample per interval, and both surfaces showing live numbers at once (c861de93).
- A terminal opened in a browser draws again. The host counts an open event socket so its pump can
  tell whether a tab is watching, and that counter fell to zero the moment the socket's upgrade
  handler returned — before the socket had served a byte — so the host fed no detector and sent no
  terminal output at all. The count now lives with the socket, and a login banner and prompt arrive
  as `terminal:data` (8d5ab0af).
- A desktop handed to a browser no longer feeds one terminal from two ZMODEM detectors. The desktop
  stands down while a tab carries it, the host feeds only while a tab is watching, and the two
  answers are one rule read two ways, so a test can assert that exactly one host feeds in every
  state of the world (222fde80, 9f53a2ce).
- `pnpm docs:build` had been failing on the tree since two charters quoted a `{{…}}` format string
  the Vue template compiler reads as an interpolation; both are marked `v-pre` and the site builds
  again (de4f6aa2).
- The plans catch up with the code in both directions: a dozen items the checkboxes still called
  open are ticked with the commits that did them, two the code had never done are not, and the
  compression the acceptance list promised is recorded as not wired (5077ca7b, 0afb4705, 12245910,
  0fc84bce).
- Two RustSec advisories that had a published fix move instead of being ignored: `url` 2.5.8 → 2.5.9
  closes RUSTSEC-2026-0592, a `Url::origin()` stack overflow on nested `blob:` URLs, and `cookie`
  0.18.2 → 0.18.3 (through `tauri`) closes RUSTSEC-2026-0594, a private-cookie nonce repeat after
  `fork()`. Both are patch releases, and nothing in `deny.toml`'s ignore list was touched.
- A long-lived command stream ends its channel for sure when its reader stops, instead of leaving
  the ending to whatever dropping the stream did. The shape was seen alive on an engine host: a
  `docker events` process whose every reader was gone, running reparented to PID 1 until the
  engine restarted. The stream now keeps the channel's write half — the way the terminal handle
  always has — so the events reader, the file tail and the stream relay end with an awaited EOF
  and Close, and a drop without the verb still hands the whole ending to the runtime. The relay
  also ends when its reader goes away between lines, which is how a pane that closed while the
  command was quiet held the channel forever (ccfaf64a).
- Closing a recorded terminal waits for the recording to be flushed: the task that owns the
  `.cast` file was aborted the moment the transport closed, so a close could return with the
  buffered last lines unwritten and leave the file empty. The close now lets that task end and
  flush, and only aborts it if it has not noticed after five seconds (0940204).

#### Known

- CodeMirror and the new editor add roughly 411 kB to the interface's main chunk (2.81 MB → 3.22 MB
  raw, about +4.8% by gzip), which is the price of the first runtime dependency the interface has
  taken on for an editing surface.
- The volume reference counts read `docker ps`'s `.Mounts` template field, whose exact string is
  taken from Docker's documented shape and the existing parse fixtures rather than measured against
  a live daemon. A daemon that prints differently reads zero, which is visible rather than silent.

#### Upstream sync

- The Linux desktop line absorbs upstream 0.7.1: terminal splits and input broadcasting, the
  CodeMirror editor rewrite with its indent preferences, directory-tree double-click and
  whole-folder upload, colour-scheme import, and the 0.7.1 version bump. The desktop workbench, the
  file browser's search/recent/kind/trash features, the CodeEditor stack and the `sevenshell-web`
  lib/bin split are kept; the upstream `TextEditor` serves the Kubernetes dialogs
  (674cf5bf, 195679a3).
- `cargo deny` ignores RUSTSEC-2026-0620, the AVX-512 backend bug in `curve25519-dalek` 5.0.0. The
  newest release has no fix, `ed25519-dalek` 3.0.0 requires it, and this workspace never compiles
  that backend (ac1ce2db).

#### Editor convergence

- The two CodeMirror surfaces now share one headless core: `lib/editor/surface.ts` owns the
  extension order, indentation, read-only and in-flight-save locking, keymaps, line-ending
  adaptation and accessibility attributes, while `CodeEditor` keeps highlighting, find, folding,
  line numbers and sizing and `TextEditor` keeps the Kubernetes form footer. Both keep their
  public props and emits, and the unused `codemirror` meta-package is gone (8a449365, 9141ab51).
- The buffer locks while a save is in flight; the dialog and the desktop window both keep the
  file's CRLF/LF ending, refuse a second write, and drop a stale read; the window's `Mod+Enter`
  saves without closing; `Mod+Shift+M` toggles Tab focus mode on both surfaces (47717255,
  20ab7417, 478507c4).

### 中文

收口版本。计划已经不再描述的三处缺陷被修掉：删除模式的设置说文件进回收站而删除路径从不读它、交接给浏览器的桌面让两个宿主同时喂同一个终端的 ZMODEM 检测器、桌面 Docker 窗的镜像页做不了 push/tag/prune/load 而 flat 视图早已全会。与之并列，六期剩下的部分落地——编辑器 CodeMirror 化并有了自己的窗口、文件浏览器多了图标视图、终端窗口用标签承载多个 shell、回收站能搜索并批量操作、系统面板收窄它读的东西——桌面还学会回答窄窗、说清它真正打包了哪款无衬线字体、并给每个配色在深色卡片上画出自己的色卡。

#### 新增

- 设置说「移入回收站」时，文件浏览器的删除真的落进机器的 freedesktop 回收站：判据只有 store 一处，能提供回收站的只有 SFTP 这道门，没能移动的路径在拒绝里被点名而不是悄悄删掉。菜单与确认框两种模式都说自己的话，危险语气只留给无法撤销的那种（3f6f453d、067985df）。
- 文件浏览器在列表旁多出图标网格视图，用桌面图标那套贴纸语言，按会话记住选择，两种视图下的选中/框选/键盘行为完全一致（2ddfc3fb）。列表下方多一条页脚，说清选了几行并给出最常用的两个动作（b7143e4f）。
- 目录自己的菜单里多出「在此打开终端」：有 shell 就复用并让它切目录，没有就开一个（59cc2eff）。
- 编辑器换成 CodeMirror 6：行号、按语言的高亮、Mod+F 查找面板与 Mod+S 保存、换行与空白显示开关、自己的字号、以及给过大文件准备的只读模式。桌面域以窗口打开、一个文件一个标签，应用域仍是对话框（2bfe7964、90860968、92a9cd60、0f952049、888dd030）。
- 文本读取现在带回文件的版本，保存可以拒绝过期的读：读回答一个戳、写把它送回来，不匹配即 `FILE-MODIFIED-SINCE-READ`，并给出三条出路——覆盖、另存副本、重读合并（a0508682）。
- 一个终端窗口用标签承载多个 shell：终端门复用已开的窗口而不是再造一个，每个标签的 PTY 在切换时保持存活，窗口只在最后一个标签关闭时才关（2f27d07d）。
- 回收站可按名称与原路径搜索，像任何文件管理器那样多选，逐条恢复、在一次确认后批量彻底删除——**每条路径各带自己的 ack，绝不一个覆盖整批**（c46be8e4）。
- 通知中心开始听见服务与转发：真跑过的动词，点名 unit 或绑定地址，每条都能跳到所属窗口（40b45d33）。
- 系统面板收窄它读的东西：服务表上有关键词与未运行计数，journal 的读按 unit 与等级在对端收窄，判据是白名单且在命令拼装之前（ed92fa7d、a8ac9ce8）。进程页可多选，逐个确认结束，遇到拒绝即停并汇总失败（1dc475f6）。报告页第三张图把网络两个方向画在与另两张相同的刻度上（d67377a6）。
- 桌面 Docker 窗的镜像页补上 flat 视图早已有的写操作：push、tag、对着可回收总量报价的 prune、归档导入与仓库登录（c7c58c54）。网络行打开自己的抽屉并列出接入的容器（d35c8723）；卷行说清谁挂载了它并可跳转（91a890e0）；每个失败条都给出刚才失败的那一步，读操作原地重试、写操作回确认步（25a3ac52）；Mod+K 在 Docker 窗内随处跳转（3941aaca）；Compose 启动会显示它正在做什么（bf50bb77）。
- Inter 与 JetBrains Mono 随包走，子集到 latin 与 latin-ext，并在其后补上字体栈一直缺的中文字面——样式表一直写在首位的无衬线字体，现在真的是构建里发出去的文件（ddccd50b）。
- 每个配色的色卡都有了能在深色卡片上看清的一面，取值来自各配色自己的深色 primary 而非品味：先前那批浅色在深色面上实测 1.04–1.37:1，其中三个彼此 OKLab 距离不到 0.04（1f9c84b4）。
- 桌面学会回答窄窗：桌面在一条断点上重排，系统面板折起页签并给表格留地板，Docker 页折起左栏与工具栏，三个桌面窗口用容器查询问自己的宽度（66a05ef8、d8a39be9、a83c1a7e、12fb479d、00093410、0c7bb000）。
- 任务栏窗口格右键给出该窗口的动词，桌面可以拉出一个矩形一次选中多个图标——文件门用 Shift 再开一扇、多选用 Ctrl/Mod 加选——而桌面监听的键位成为一张表、由帮助层读取，而不是谁都要重抄一遍（25891333、3aaf36fa、eb3df035）。有窗口可指的每条通知现在都指过去；没有的两条记下了原因（cd75013e）。桌面图标文字的底板对纯白实测 5.33:1，而不是原来的 95%（6a07d958）。
- 目录的文件门只开一个窗口，除非 Shift 要第二扇；快捷方式按路径各一个窗口，因此同一个门按两次是抬起已有窗口，而不是再付一个浏览器句柄（dcc49591）。
- Linux 桌面工作台有了它从来没写过的文档：`architecture.md` 里内嵌浏览器宿主一节（含它**没有**继承的 `Host`/`Origin` 校验）、指南里的一页、两份 README 里的条目（bd37cee7、5860ac88、3e00d9fd）。
- 终端的查找条在 aria 标签之外带上了稳定的钩子（条本体 `data-terminal-find`、输入框 `data-terminal-find-input`），与文件面板的搜索框一致——驱动与诊断从此可以点名查找条本身，而不是落在别的面板的搜索框上；一套用例同时钉住 Shift+PageUp 等滚动键直达 xterm 自己的滚动，不在半路被吞掉（a4a8939c）。

#### 修复

- 非终端工作不再在终端连接预算吃紧时继续往上堆：容器命令与通用文件浏览器在借用前先确认还剩两个名额，否则改走同一对端的连接池——池能突破终端连接那条不可扩容的硬顶。显式绑定终端的文件浏览器仍随其终端（b0225a28、21e6ecb8）。
- 跟随流看门狗里最后一道死亡窗口已关闭：客户端在 A 启动子进程之后、PID 送达 B 之前死亡时，不再留下 PID 1 的孤儿。A 的模板现在把子进程扣在起跑线上——先打出标记，再阻塞在 exec 通道自身 stdin 的 `read -r gate` 上，直到客户端放行才进入 `wait`。客户端先把 PID 写给 B，再给 A 写一个换行门闩字节；若在此之前死亡，A 的门闩读遭遇 EOF 并亲手杀掉子进程；若在 PID 写出之后死亡，B 按 PID 击杀、A 的门闩 EOF 也击杀，双杀无害。门闩在 stdin 上而非内部命令的 stdout 上，所以被跟随日志中长得像门闩字节的行不会被吞掉，门闩字节也吃不掉流数据。新增两个进程内实验室在窗口两半分别杀死客户端，断言无孤儿、两个预算名额都释放；摘掉门闩的反向探针以孤儿失败，装回即绿。数据投递与既有死亡形态保持不变（1b033138、7268d28f）。
- 容器 shell 成为当前标签时，主机监控面板不再披着红色错误横幅。在容器里打开 shell 会盖下一张普通终端标签、骑在桌面自己的会话上，而监控跟了上去：它的句柄是容器 exec 通道，后端对它的采样请求以 `APP-UNSUPPORTED` 拒答，面板就把这声拒绝画得像坏了什么。句柄现在说明自己是什么——`openHandle` 把它创建的每个标签都标为骑在 exec 通道上——于是监控的 target 既不跟随这张标签，也不会把这条通道当成会话的终端拣走：面板落进与本地 shell 相同的安静状态，也不再向注定拒答的句柄发送命令（32d4cc2a）。
- 跟随流的远端进程现在在每种死亡形态上都随客户端而死，而不只是通道。等到的 EOF 与 Close 能释放会话名额，却到不了安静引擎上的 `docker events`：宿主被硬杀后它仍以 PID 1 的身份活上几个小时——每条生命周期漏一只，在真机上数出来的。早先的单通道包装器已被证伪：本应用的 exec 通道在打开时 stdin 就 EOF，包装器当场杀掉子进程，流变成零字节。三种跟随——引擎事件、日志跟随（含 compose 方言）与文件 tail——现在在同一条连接上开**两条**通道：A 用一个常量运行内部命令，把子进程 PID 打在一行带随机令牌的标记上；B 是一条常驻哨兵，读客户端同步写入的那一个 PID，并在自己的 stdin 终结时杀掉它。B 的终结在礼貌 Close、客户端 SIGKILL、TCP RST 与 sshd 死亡四种形态上都会到达，所以击杀全部命中。两个名额原子获取、一起释放（新增 `Sentinel` 持有者与配对账本），events 让位时交出整对；流里只吞掉那一行标记，真实输出中的诱饵标记原样转发。两个模板都是常量、经一个有测试的助手转义、只按 PID 击杀；传输、一次性捕获、pty 执行与隧道保持裸命令。真机读数：120 字节真实日志完整通过，硬杀孤儿相对五只基线增量为零，优雅停止后两个名额都释放（f1ea8305）。
- 点击通知中心里容器任务的提示，现在直接落在 Docker 管理器的镜像页而不是概览：流结束所报告的任务是一次拉取或推送，管理器画它的地方正是这一页——管理器的起始页离「可以被指定」本就只差一个 prop。让出通道的流结束（事件流为别的流腾出通道而让位）不再被播报成「任务已结束」：它只说明发生了什么，不许诺任何跳转，正如电源与浏览器交接的提示从不指窗口（d9b2663e）。
- Linux 桌面的部件栏与监测面板不再各持一个定时器打同一条连接。两者都在 2000 ms 上采样，而后端对一条连接只允许一个采样在途，于是慢半拍的那个每个周期都被拒绝为 `APP-BUSY`——桌面显示着真实数字，右边的面板却一直是破折号和一条红条，两者同开多久就持续多久。部件栏现在是监测 store 那份引用计数的轮询的**观看者**：一个所有者、每周期一个采样，两块界面同时显示实时数字（c861de93）。
- 浏览器里打开的终端重新能画出内容。宿主靠「有几个事件 socket 打开着」判断有没有标签在看，而这个计数在升级处理函数返回的瞬间就归零——那时 socket 一个字节都还没送——于是宿主不喂检测器、也不发任何终端输出。现在计数与 socket 同生命周期，登录横幅与提示符都会作为 `terminal:data` 到达（8d5ab0af）。
- 交接给浏览器的桌面不再用两个 ZMODEM 检测器喂同一个终端。桌面在标签承载时让位，宿主只在有标签看着时喂，两个答案是从同一条规则读出来的两个方向，因此测试可以断言「任何状态下恰好一个宿主在喂」（222fde80、9f53a2ce）。
- `pnpm docs:build` 自两份章程引用了一处 `{{…}}` 格式串起就一直失败——Vue 模板编译器把它当插值。两处改用 `v-pre`，站点重新可构建（de4f6aa2）。
- 计划在两个方向上对回了代码：十几个复选框仍称开放的项目被勾上并附交付提交，两个代码从没做过的没有勾，验收清单许诺的压缩被如实记为未接线（5077ca7b、0afb4705、12245910、0fc84bce）。
- 两条已有修复版本的 RustSec 公告改为升级而不是豁免：`url` 2.5.8 → 2.5.9 关闭 RUSTSEC-2026-0592（嵌套 `blob:` URL 上 `Url::origin()` 的栈溢出），`cookie` 0.18.2 → 0.18.3（经 `tauri` 引入）关闭 RUSTSEC-2026-0594（`fork()` 后私有 cookie 的 nonce 重复）。两者都是补丁版本，`deny.toml` 的豁免清单一个条目都没动。
- 长驻命令流在其读者停下时确定地关掉自己的通道，而不是把结尾交给「丢弃时碰巧发生的事」。这个形态在引擎主机上被活捉过：一只所有读者都已离开的 `docker events`，以 PID 1 的身份活着，直到引擎重启。流现在像终端句柄一直做的那样握住通道的写半边——events 读者、文件 tail 与流中继在每条停下的路径上都以「先 EOF 再 Close」收尾，没走这个动词的丢弃也仍会把完整的结尾交给运行时。中继还在「两行之间读者就走掉」时结束自己——这正是引擎安静时关掉的面板把通道握到永远的那条路（ccfaf64a）。
- 关闭一个正在录制的终端会等到录制落盘才返回：持有 `.cast` 文件的任务在传输一关的瞬间就被中止，关闭可能带着仍缓冲着的最后几行返回，文件是空的。关闭现在让该任务自行结束并 flush，五秒仍未收尾才兜底中止（0940204）。

#### 已知

- CodeMirror 与新编辑器给界面主 chunk 增加约 411 kB（2.81 MB → 3.22 MB 原始，gzip 约 +4.8%），这是界面为编辑面承担的第一个运行时依赖的代价。
- 卷的引用计数读的是 `docker ps` 的 `.Mounts` 模板字段，其确切字符串取自 Docker 文档形态与既有解析夹具，未对活守护进程实测。打印方式不同的守护进程会读成零——这是可见的失败而非静默的错误。

#### 上游同步

- Linux 桌面线吸收上游 0.7.1：终端分屏与输入广播、CodeMirror 编辑器重写及其缩进偏好、目录树双击展开与整文件夹上传、配色方案导入，以及 0.7.1 版本号。桌面工作台、文件浏览器的搜索/最近/类型筛选/回收站、CodeEditor 栈与 `sevenshell-web` 的 lib/bin 拆分全部保留；上游 `TextEditor` 只服务 Kubernetes 对话框（674cf5bf、195679a3）。
- `cargo deny` 豁免 RUSTSEC-2026-0620（`curve25519-dalek` 5.0.0 的 AVX-512 后端缺陷）：最新版本没有修复，`ed25519-dalek` 3.0.0 又要求它，而本工作区从不编译该后端（ac1ce2db）。

#### 编辑器收敛

- 两套 CodeMirror 编辑面共用同一个无头核心：`lib/editor/surface.ts` 统一扩展顺序、缩进、只读与保存中锁定、键位、行尾适配与无障碍属性；`CodeEditor` 保留高亮/查找/折叠/行号/字号，`TextEditor` 保留 Kubernetes 表单底栏。两壳的 props/emits 不变，未使用的 `codemirror` 元包已删除（8a449365、9141ab51）。
- 保存进行中缓冲被锁定；对话框与桌面窗口都保留文件原有的 CRLF/LF、拒绝重复写入、丢弃过期读取；窗口的 `Mod+Enter` 只保存不关窗；`Mod+Shift+M` 在两个编辑面上切换 Tab 焦点模式（47717255、20ab7417、478507c4）。

## [0.6.0] - 2026-11-22

> This is the Linux desktop line's 0.6.0. Upstream's own 0.6.0, cut the same day from the shared
> line, is listed below the 0.7.x releases.
>
> 这是 Linux 桌面线的 0.6.0。上游同日从共享线切出的 0.6.0 列在 0.7.x 各版本之后。

### English

The desktop-workbench release. The Linux desktop grows into a full operating-system shell —
floating windows, a starter, a taskbar, widgets, wallpaper, trash, a Docker manager, forwards,
services, logs, batch execution — and the whole desktop can be handed to a system browser at a
loopback address. The Docker window speaks the reference manager's language end to end: event-fed
lists, a create wizard with templates, batch actions, the update sweep with a notification group,
the cleanup centre, the volumes page, the upgrade transaction, a Compose page whose YAML edits
behind a rebuild gate, and the logs' search, merge, copy and download. The interface's charts draw
from one six-primitive vocabulary on one threshold. Underneath it all, the SSH connection learns
to mind its own session slots: a budget with the events stream's graceful yield, and a carrier
pool that rides a second connection when the first is one slot from full.


#### Added

- A host keeps a carrier pool: the carriers a fresh open would have opened one at a time belong to
  a group keyed by the peer they serve (host, port, account, credential kind, route), every channel
  a pooled carrier is asked for is placed on the member with the most room, and the channel that
  finds the freest carrier one slot from full brings up another connection instead of taking the
  last slot — bounded at three, dead carriers marked down by the first open that meets the death
  and refilled in place with the same pinned key and stored credential, idle carriers closed on the
  next handout, and the events stream never routed and never grown for (8796e26, 75ac7b5).
- A connection keeps a channel budget: every session channel it opens is counted under the feature
  that asked (events, logs, pty, exec) and released when the channel ends, an open that would cross
  the ceiling of eight is refused before the server sees it with an envelope that names the
  arithmetic and the holders, and a full budget whose holders include the events stream closes it
  first and gives its slot to the new ask (4ca2007).
- The container workspace rides the budget: a merged log view asks how much room is left and opens
  only the streams it fits — one stream is always attempted, the guests are trimmed with the trim
  named in the merge panel — and the events stream that yielded tells the interface with its end
  event, which answers by following the list with a read every ten seconds, saying so on a notice
  banner, and leaving the reconnect to the person (14635b6).
- The budget's flows are pinned from the ledger to the drawer: the lab proves the count tracks a
  held stream through its end, an open over the ceiling never reaches the server, and a full
  budget yields the events stream and hands its slot on; the interface proves the yield degrades
  to the ten-second refresh without a reconnect, a non-budget refusal keeps the backoff, and the
  merge opens only what the room covers with the trim named (b34b87c).
- The system panel opens onto a services summary — how many units run, how many failed, how many
  neither, the failed count the one that acts and narrows the table to the failures — the rows
  wearing the desktop's status light, the machine's own facts (distribution, kernel, uptime,
  timezone) on a line of their own that wraps instead of truncating, a skeleton for the first
  read alone, and the numeric readings off the monospace face and onto the numbers track (1998c42).
- The services window draws its three states: the first read is the rows' skeleton and only that
  read — a refresh keeps its rows on screen, so nothing flashes — a failed read is the banner with
  the retry beside it, and a host with no listeners says so with the way out (the forwards
  manager, which the pane opens) (1998c42).
- The tail window shows the rate the lines land at: one bar a second while the stream is followed,
  the last minute of them, gathered on this side and standing still the moment the stream does;
  the open's wait joins the paused banner's shape (1998c42).
- The forwards window's rows carry the status light — filled green is a tunnel carrying a
  connection, hollow is up but idle — the add form keeps the group rhythm, the empty state hands
  the caret to the form, and the failure banner carries the retry (1998c42).
- The batch row's settled states draw as the same dot light — hollow has not run, filled green
  succeeded, filled red failed — the result readings wear the numbers track, and the results'
  empty state hands the caret to the command box (1998c42).
- The trash's size column wears the numbers track, its failure banner carries the retry, and a
  failed read no longer draws the empty-trash drawing underneath it (1998c42).
- A transfer row names how fast its bytes move: the polled counter's delta over the gap between
  reads, drawn with its unit, the dash until an interval has closed and nothing once the row has
  stopped; the panel's counts wear the numbers track (1998c42).
- An image's drawer lists the tags its repository holds: one row per tag with size and day, each
  wearing the update column's own three states — the sweep asks the registry a few lanes at a
  time, a tag nobody has asked about reads not checked, and the engine's answer arrives as one
  read-only `image_tags` question behind the existing bridges (b91320a, bf5b421).
- The drawer's layer view reads in the numbers' own track: the layer index and every size sit in
  tabular numerals instead of the quoted-text face the commands keep (bf5b421).
- The create wizard keeps named templates: a set of answers saved under a name on the first step,
  filled back in the way a clone ask does, applied or deleted from the shelf it lives on — a
  local plain-text store that says so, and a clone ask that stays the stronger prefill (4eed753).
- A container's memory share reads as a bar beside its number: one tiered capacity bar per row,
  drawn from the same answer the column already sampled (f384776).
- The desk widgets show shape as well as numbers: the processor and network cards each draw a
  strip of the pump's own last sixty samples — standing still the moment sampling stops — and the
  storage card a capacity bar wearing the tier its reading earns, in the workbench colours the
  wallpaper allows, with a hot processor's number wearing its tier too (2050664).
- The docker window's overview reads at a glance: three tiles — containers, images, and the
  engine's health, whose number is the count the lamp beside the rows used to say, red when the
  engine is not well with the sentence still on its tooltip — each pressing through to the page it
  counts as before, and the three charts titled with their series' newest reading, unit and all;
  the single container's monitor draws the same titles (2050664).
- A container's log view answers a search: a query read as a literal or as a regular expression,
  every hit drawn as a mark, the count read n of m beside the field, and a step back or forward
  that wraps around and scrolls to the line it lands on — the streams never restart for it, the
  lines that arrive while it runs are matched as they land, and a pattern the engine refuses is
  said beside the field instead of thrown (7384f70).
- The log view can read more than one container at once: the merge picker joins up to four
  containers of the same session into one view, every line prefixed by the container that wrote
  it in a colour per source, the prefixes switchable, and a guest whose stream ends marked ended
  while the others keep coming (7384f70).
- The log view's copy-all and download hand out exactly what is on screen — the received lines
  only, filtered the way the view shows them, each merged line carrying its prefix — and the
  download is named for the containers it came from and the day (7384f70).
- The Compose page's log window filters by service: the services read out of the lines' own
  `name |` prefixes into a dropdown, the prefixes wearing a colour per service, and a service
  with nothing left to say is said so rather than drawn as a blank (7384f70).
- The monitor window opens on how the host is doing now: a status band of readings under the
  host's name, CPU and memory trend charts drawn from the store's own history with the memory
  line wearing the tier its reading earns, the processors' share as one bar per column, disk
  rows carrying a tiered capacity bar, and a ring for swap — with the kernel, the processor
  model and the rest of the static detail kept below the first screen (045c94f).
- The report's charts stand still instead of lying: the CPU and memory history grows only while
  samples arrive, an interval that cannot be measured sends no point rather than a zero, and a
  host that has not answered yet is said so with a retry that asks again now (045c94f).
- A ticked container list is a batch: start runs at once; stop and remove are asked about once with
  the consequence said for the lot; every row carries its own loading word while it waits; and the
  engine's answers come back sorted into one summary — succeeded, already-in-the-requested-state,
  refused, with the first ten refusals named (37acbb1).
- The image list's update column always answers — not checked, up to date, new version — and the
  page's own check-for-updates button sweeps every image the engine can question, a few at a time,
  with the count read on the button while it runs and the list usable the whole way (37acbb1).
- A sweep that finds a newer image tells the notification centre, in its own images group, once per
  finding; re-running the sweep does not repeat what it already said (37acbb1).
- The Docker window has a cleanup page: the engine's own `system df` reading comes first — four
  rows, each with what it occupies and what the engine says it could give back — and the prunes sit
  beside the numbers they would change, one checkbox per tier with the volumes tier out by default
  and its warning said beside it; every destructive flag leaves only the page's own confirm, one
  refused tier does not stop the others, and the reading is taken again when the run is over,
  which is the receipt (d742917).
- The Docker window reads its volumes: name, driver, mountpoint, and the size when the daemon
  prints one at all — no create anywhere on the page, and a volume a container still mounts is
  refused by the engine, its own sentence kept on the strip beside the catalogue's rendering
  (d742917).
- A container row's menu carries "upgrade": the transaction pulls the image reference first and
  nothing destructive happens until the pull has answered — a pull that fails or says up to date
  leaves the old container untouched — then stops, removes, and creates the replacement from the
  parameters the inspect read back, item by item; a run that fails past the removal keeps the
  original request for a retry, and the original image is still on the engine for a manual way
  back (d742917).
- The desktop Docker engine answers the lifecycle words behind that page: `system df` and
  `volume ls` as reads, and the tiered prunes — stopped containers, unmounted volumes (bare, never
  `--all`), dangling build cache, one named volume at a time — each destructive word behind an
  acknowledged flag and its own journal entry, with the volumes capability probed once at engine
  open and `run --entrypoint` carried for the upgrade (22dfd8f).
- A Compose project's file edits in place on its own page: the editor reads the file through the
  session's file channel, shows the save as a line diff before anything is written, and the apply
  that rebuilds — `docker compose up -d` on the file as saved — is asked about first, with the
  acknowledgment that a rebuild stops and starts the services (79523cc).
- A container row's menu asks for the Compose service snippet its inspect would make: a read-only
  conversion that writes the parameters into YAML and names every one it could not express, with
  the value it carries, instead of dropping it; the snippet copies or downloads by its own hand
  (79523cc).
- A Compose project exports as a download of the file the engine's host holds, named for the
  project it came from (79523cc).
- The Docker window's rail counts its Compose entry the way it counts containers and images: the
  running projects, handed up from the page that reads the list (79523cc).
- The containers' and the Compose projects' tables trim their secondary columns for a window
  under 900px — no card rearrangement, the table stays a table — and a column the person shows or
  hides is remembered in localStorage, the primary columns never hiding (79523cc).

#### Fixed

- A docker engine that renamed the health column refuses the container list's template with
  "can't evaluate field Health"; the list is asked once more with the renamed column and the
  engine's taste is remembered, so the v29 daemon's window opens full instead of to a refusal
  banner (3de88aa).
- A docker window that opens to a command with no verdict no longer stops at "the container
  runtime refused docker ps": the channel ending before the server said how the command did
  travels marked on the envelope, an idempotent read is asked again once on the same connection
  (a verb that changes the engine is never repeated), and the banner and connect-failed block
  draw what the engine actually said on a line under the summary sentence, so the reason a
  refusal happened is readable at last (c811b1d).
- A window coming back to the desk can no longer hang off its edge: restoring a maximised window
  and showing a minimised one clamp the geometry they were remembered at into the work area as it
  is now — the forwards window that used to reopen with its title half off the desk, and a desk
  that shrank under a maximised window, both land whole (4c96c4b).
- The settings close question names its three answers in the verbs it asks with: the buttons read
  "Save and close", "Discard changes" and "Stay on this page" instead of a cancel, a "drop" and a
  "write them and close" the sentence never used, in both languages (39eef29).
- The batch window's empty host list says why it is empty — a library with nothing saved yet
  versus one whose saved sessions are all consoles a batch cannot ride — and hands over a
  new-session entry that opens the session editor, instead of claiming no sessions were saved
  while one sat in the library (987fba8).
- The log-tracking window's follow button speaks the desktop's accent primary at the row's end,
  the way the docker window's create does, instead of a grey full-width bar of its own classes
  (ab94ff3).
- The title bar keeps an accessible name on every button over a settings tab — its own buttons
  already did, and the tab strip's buttons now say their tab as an attribute too, wherever the
  strip is drawn (66535c6).
- A terminal's connection can no longer be driven out of channels by its own monitor: a command
  whose channel is abandoned on timeout or refusal now sends Close, so the server frees the
  session slot instead of holding it until the whole connection dies — the outage where
  everything on one host answered "无法打开或使用 SSH 通道" came from slots held exactly this
  way (3dce0a6).
- The monitor backs off instead of hammering: a host that starts refusing channels is sampled
  again after a pause that doubles from 10s to a minute's cap, one sample at a time per
  connection, and the pause's error says why and how long (3dce0a6).
- A host whose fresh connections keep failing is not re-dialled at the rate the pages poll:
  reconnects pause with exponential backoff and jitter, capped at 30s, answered immediately
  with the failure count and the seconds left, and a success forgives the history (3dce0a6).
- A server refusing a channel open is reported as "the connection's session slots are in use"
  with its own error code (SSH-CHANNEL-REFUSED), so the interface can say what is wrong instead
  of a generic channel failure (3dce0a6).
- The desk widgets skip a tick while the previous sample is still on its way, so a sample slower
  than the 2s interval no longer stacks a command per tick on the terminal's connection
  (3dce0a6).

- The Docker manager's create action sits on the containers page's own toolbar; the empty pane
  header that carried it alone, and the second create button beside it, are gone (container).

- The desktop container row carries its own actions — shell, logs, files, start/stop and the one
  menu — instead of a lone ellipsis, and a memory column shows each container's share once the
  engine's stats answer arrives (114ad96).
- A container's logs open from that row's own button and stream in the desktop window (114ad96).
- The desktop's transfers window says what an idle panel means — nothing is moving, and where a
  transfer would come from — instead of drawing a blank frame.
- The container list's memory sampling skips itself while the engine connection is not open,
  instead of asking the backend with a connection that isn't there.

- The scrollbar is the application's own everywhere: thin, translucent and inside the panel's
  borders, on every surface that scrolls (8205762, 35bf33d, 48360a3).
- A selected row in the file tree leaves the panel's border visible instead of painting over it
  (35bf33d).
- The sidebar keeps every label whole, and a session's hover card opens under the workspace toolbar
  instead of covering it (48360a3).

- The VMware inventory's Windows-style separators are understood on every platform, so a machine's
  name falls back correctly wherever the host runs (7e020e3).

##### Added

##### The charts stop being three private shapes

- The desktop's charts draw from one vocabulary now — a bar row, an area, a ring gauge, a mini bar,
  a stat tile and a widgets' trend strip, all painted from the theme's tokens and all asking the
  one threshold: 90 wears amber, 95 wears red (0a29895).
- The monitor panel's usage bars wear those tiers for the first time — 90-95 amber, past 95 red,
  calm green, and a reading that never arrived keeps the neutral ink (0a29895).
- The system panel's disk rings gain the amber step: they went straight to red at ninety, so
  ninety-four and ninety-nine wore the same colour (0a29895).
- The Docker windows' three trends are areas now, not bare lines — the samples are intervals, not
  a continuum — and the memory line wears the tier its reading earns (0a29895).

#### The desk grows a desktop's daily shape

- Windows reopen where their kind was last left: each kind's geometry is written down per session
  a hundred milliseconds after the last change settles, clamped into the desk as it is now, and
  the default opening grows to 900×600. The taskbar gains a desktop cell that empties the desk of
  visible windows and brings everything back on the next press, and the window in front is marked
  the way a launch dock marks it — a 3px bar at the cell's left edge over the wash — as the bar
  reads in three segments: getting around, what is open, the system end (d9c0558, 84b7d2b).
- The starter sheet learns to search: a 380px field that takes the focus on open, filters the
  grid after a 300ms settle, and says when nothing matches; the grid takes the reference launch
  sheet's 172px columns and the sheet arrives with the slight scale-down step (a2db09d, c6f7b6b).
- The machine's vitals sit on the desk as widgets — system (host, uptime, load), CPU busy share,
  network rate, and the fullest filesystem's fill — each card a button into the window that can
  explain its readings. Rates need two samples a known distance apart; storage wears the 90/95
  threshold colours; the pump runs only while this desktop is the tab on screen and the
  application window is visible. The set is per session, toggled in the desktop's settings
  (fcf2a5f).
- The wallpaper grows two forms beside the gradients: a solid colour with the opacity the washes
  get, and a custom picture scaled to the desk and kept on this device's storage — the session
  carries only the decision, so moving it costs the picture, not the face, and a picture without
  its bytes is the plain surface, never white chrome on a light ground (eddc0cf).

#### The desk takes the world in, and deepens its windows

- The desk takes files from outside: dropping them uploads to the session's home, the hover says
  plainly where they will land, and an upload in flight asks before the page goes away
  (6e19e8a).
- A notification centre rung by the bell: transfer completions and failures, a followed log's
  stream ending, a container task's stream ending, and the power receipt land as grouped entries
  with an unread count on the bell, opening the panel marks the batch read, and clearing needs
  the confirmation every destructive action here uses (a388faa).
- One empty state for every empty surface, drawn once: a line-drawn illustration per scene —
  no data, a load that failed, no file, no disk, no search result — at three sizes, worn by the
  trash, the container list, the image page and the notification panel (7b4c618).
- The light host's desktop: the workbench token family splits into a light default and the dark
  values it always had, while everything drawn over a wallpaper keeps the fixed white text, so
  the wallpaper line holds in both themes (75da8ca).
- A window resizes from its eight edges and corners, and dragging toward a screen edge shows
  where a snap would land — half the desk for an edge, a quarter for a corner — with the landing
  on release (bfc7e5f).
- The launcher key and Alt+Tab belong to the desk: Meta opens and closes the starter, Alt+Tab
  walks the visible windows in stacking order and does not reach into a terminal the focus is
  inside (3d2cc2f).
- The widgets' column no longer covers a door: on a narrow desk the door grid reserves the
  widgets' column, the way the reference reserves its dock's width (6893c36).

#### The desktop wears tokens, and the Docker window speaks the reference language

- The desktop chrome's colours, durations, shadows and radii moved into a `--workbench-*` /
  `--wb-*` token family in `globals.css` — glass pane, glass border, on-picture text, accent teal,
  danger, menu skin, three surface elevations, the wallpaper gradients, the reference desktop's
  three durations and two easings, three shadow tiers, the two-layer icon-label shadow, and two
  radius steps derived
  from the corner style. The window, status bar, taskbar, starter, desktop pane and the desktop's
  teal menu read the tokens instead of inline literals, with no literal colour left in any of them
  (fe64549, 6639435, 9a4664c, 249bcff).
- Two shared primitives for what the desktop draws: **WbButton** (primary/secondary/ghost at two
  sizes, with a busy state) and **WbTag** (a state on a light wash of the colour it means —
  success, danger, warning, neutral) (249bcff).
- The desktop's Docker window speaks the reference manager's language: a 220px side navigation
  with count badges that offers the overview alone while the engine is unreachable, an overview
  page with three pressable summary rows, a health lamp and CPU/memory/network lines drawn from
  stats sampled every five seconds only while somebody is looking, a container list whose states
  are tags from a nine-state table and whose actions gather under one menu with the write in
  flight named on its row, an image page with a used-status column and a pull dialog that checks
  the tag as it is typed, and a removal confirmation that says plainly that the container's data
  goes with it. The application's container tab is unchanged — the same pane draws both, and the
  tab's layout is the untouched default (03d1bf3).
- The Docker window's containers page grows the reference manager's create wizard: the header's
  one primary button opens three steps — basic settings, advanced settings in partition cards
  (ports, volumes, environment, networks, capabilities, command, resource limits), and a review —
  with every row checked as it is typed, the fields the engine's create request carries mapped
  whole, "start after creation" starting the container the engine just made, and the sections the
  request cannot carry yet drawn and marked as not applied. The application tab's own create
  dialog is untouched (39fae03, 699ea39).
- The Docker window grows a **networks** page in the reference manager's shape: name, driver,
  subnet, gateway, IPv6 and attached-container count under a 300px search, a create form that
  checks the subnet's CIDR and the gateway as they are typed, and removal behind the
  confirmation — a network the engine refuses because containers are still attached answers with
  the engine's own sentence on the page bar. The list reads when asked, never on a timer
  (9c18ef3; the engine's verbs and in-use refusal rode in with aa361c4).
- The Docker window grows a **Compose** page: projects with status tags and folded
  service-and-container counts, a creation wizard (the engine's name rule, an absolute directory,
  a YAML field that refuses broken indentation line by line, start after creation), up, down and
  restart behind the Caution gate — down says plainly the containers stop and are removed — and a
  log window that follows the engine's stream. A host whose engine cannot reach compose keeps
  only the overview, the way the reference degrades (6254720).
- The create wizard's seven advanced fields now reach the request: privileged, capabilities,
  networks chosen from the machine's own list, a memory limit, CPU weight, labels as rows, and
  per-volume read-only — the "not applied" markers leave the review (3b86ae5).
- A desktop can be handed to the system browser: the tab's chrome action — and its right-click
  menu's entry — opens this machine's desktop in the browser at a loopback address only the
  device itself can reach, one random token per application run carried in the address's
  fragment, and the application's own tab collapses to a hosting card: the connection and its
  secrets stay with the application, the interface's rendering budget moves to the browser, the
  card offers the link again (the host may have stepped down and changed its port), and one press
  takes the desktop back inside with its memory intact. A desktop opened in one of the browser's
  own windows rides the same handover — the browser tab starts straight at the deep-linked desktop
  (5e5b255, 7be2604; the embedded host itself rode in with d33bb5d).
- The browser tab carrying a hosted desktop asks before leaving while bytes are still moving, the
  same question the desktop's own drop target asks (2d94d22).
- A container's row menu gains **Monitor**: a dialog that samples the engine's per-container stats
  every five seconds — only while it is open, its window is in front and the page is visible — and
  draws CPU, memory and network as the overview's own lines do, the network as a rate measured
  between readings rather than a running total. The three chart panels became one shared shell
  (`StatSparkline`), so the overview and the monitor draw the same line at the same measure
  (da714bf).
- A container's row menu gains **Clone**: the pane inspects the container and opens the create
  wizard pre-filled from it — image, name with a `-copy` suffix, privileged, capabilities, labels,
  networks, ports, volumes, environment, command, CPU weight and memory limit — and the copy starts
  **unstarted**, the way the reference manager copies. The advanced fields the wire does not carry
  in its curated shape are read from the inspect document itself, so nothing new crosses the
  contract (17883b0).
- The container drawer's detail gains a labels section, read from the same inspect document; the
  JSON tab and its copy button were already there (17883b0).
- The log view gains an **errors only** switch: `docker logs` hands both streams down one pipe, so
  until the wire carries a stream tag the view keeps the lines that say something went wrong — and
  says so plainly when the filter leaves nothing, instead of looking like a container that has
  written nothing (96b3272).
- A desktop handed to a browser keeps its launcher: the tab's operating system eats a lone Meta
  press before the page sees the release, so Alt pressed alone opens the starter as well — the
  same "pressed alone" rule, disarmed by any other key, with Alt+S still somebody's shortcut
  (290cb37).
- The rename dialog's button names the write while it runs (`Renaming…`), and the six desktop
  Docker pages hold the reference manager's 850px floor — below it the content scrolls sideways
  instead of squeezing every column into a sliver. The application tab's layout is untouched
  (e300612).
- The Docker window's container list follows its engine by itself: the engine's own event stream
  (new `container_events_start`, probed once at open into an `eventsAvailable` bit) feeds the list,
  which reads itself once a burst settles (300ms) and realigns with a forced full read the moment
  the stream comes back — an engine without the bit keeps the manual refresh and is never polled,
  a hidden window queues nothing and reads once on return, and an ended stream reconnects on a
  geometric backoff from 1s to a 30s ceiling (204198b, 057958f).
- A container's log stream mends itself across a restart: when the follow ends because the
  container stopped, the drawer watches the list for it running again and reopens by itself,
  saying so while it waits; three reopens that ended without a single line hand the view back to
  the person, with the restart button that was always there (057958f).
- A container action that arrives late is a success with a name, not an error: a stop or remove
  whose container the engine had already settled, a pause that raced its own pause, answer
  `AlreadySatisfied` through the whole pipe, and a second click on the same write meets the first
  call — a double click is one stop, not two (204198b, 057958f).
- A container row draws the engine's healthcheck verdict beside its state (`ps` gains a `.Health`
  column; `ContainerSummary.health` stays off the wire when there is no healthcheck), and the
  overview counts a failing healthcheck inside a running container as an unhealthy engine
  (204198b, 057958f).

#### The file panel and the batch panel remember how they were used

- The file panel remembers this session's own habits: the listing comes back in the order it was
  last left in, the directories the session walked into collect into a **recent** menu beside the
  bookmarks one (newest first, capped, cleared in one press), and a row of kind chips — folders,
  documents, images, archives — narrows the listing by extension, composing with the search field.
  All three are device-side and per session; the kind filter and the search are written nowhere
  (1eb6cfb).
- The batch panel keeps the commands it has run: a run lands in a device-side history (newest
  first, capped, a repeat of the newest collapsed), a popover beside the command label offers it
  back one press at a time, and the box walks it with the arrow keys the way a shell does — up
  from the first line, down back to whatever the box said before the walk started (7ae6366).
- The transfer panel grows a **failure summary**: the failures gathered in one dialog with the
  first ten named, a "and N more" line, and a retry on each; a standing "done N / remaining M"
  tally sits in the header, and clearing the settled ones leaves anything still moving alone
  (77e98b9).

#### Linux desktop workbench

- A new connection type, **Linux desktop** (`linuxDesk`): an SSH session whose front page is a
  desktop workbench — the system card (operating system, host name, live processor, memory and
  disk readings), file quick entries with this session's recent directories, the session card
  with entries to the terminal, the file browser and the monitor pages, and power actions behind
  a confirmation and the policy matrix. It is an ordinary SSH session underneath — the same open
  order, the same host-key decisions, no remote footprint — and every surface it draws rides the
  connection it already carries (00c2c5a, 0d15ee3, 426a058, 51b2757, ae0cc7a…44373bd, a026fe2).
- The session editor's workbench section: a per-machine backdrop choice (default or one of four
  built-in wallpapers), stored on the session; the vault document moves to schema 13, and older
  documents open with the default (00c2c5a, 51b2757).
- A file browser can be opened onto the path an entry named, from the workbench's recent list
  (44373bd).

#### A desktop that behaves like one

- The workbench tab is now a desktop rather than a card page: the wallpaper covers the whole tab,
  an icon grid starts at the top left (home, terminal, monitor, system information, trash), icons
  open on a double-click or Enter and answer a right-click, a thin taskbar mirrors this session's
  open tabs and carries the power actions, and the readings moved to the monitor's system page
  (9d3178e).
- Shortcuts: a right-click on the desktop adds a path shortcut, the icons can be removed from their
  own menu, and the layout is remembered per session in the window's own storage (9d3178e).
- A trash, over the freedesktop layout the machine already keeps (`~/.local/share/Trash`) and
  entirely through the session's own file channel — nothing is installed and nothing runs. An entry
  can be put back where it came from, deleted for good, or the whole trash emptied behind a
  confirmation and the policy matrix; an entry whose sidecar cannot be paired is listed and
  deletable but not restorable, because putting it back would be a guess that writes somewhere
  (0472f31, 823defa, 98a716e, 80fc692).
- **Correction (2026-11-28): the claim that a file-browser delete lands in the trash by default does
  not hold in the current build.** The setting exists and defaults to `trash` with a direct-delete
  choice beside it, but the delete path never reads it — a delete from the file browser still
  removes the file outright, and the trash-move command has no caller in the interface. The trash
  window described above is real; it is the default-delete routing that is not wired. The fix is
  chartered and in progress in the closeout phase (see the D-1 row of
  `docs/开发计划/20261128-2310-linux桌面收口与优化-开发计划.md`; the setting is written at
  `apps/desktop/src/stores/preferences.ts:211` and the delete path that ignores it runs through
  `apps/desktop/src/stores/files.ts` `removeMany`). This entry will be replaced with the shipped
  fact once that lane lands.
- The process page gains its one write: "End process" on a row's menu, behind a confirmation, the
  policy matrix and an audit line (790e371, 5d355bd).
- A **system panel** over the desktop reads what the machine says about itself — services with
  their systemd state, the block-device tree, the accounts that can log in, interfaces with
  addresses and counters, routes and resolvers, and the journal's tail — and can start, restart or
  stop a service, with stopping behind a question and the policy matrix (8bdbdfd, a7310b4).
- Icon chrome on a wallpaper no longer follows the interface theme: white with a soft shadow, so
  a light theme's dark labels are never drawn on a dark picture (a7310b4).
- The system panel's disk section no longer goes blank on a machine whose disk has no partitions:
  the shell leaves an empty `children` list off the wire, and the panel now reads its absence as
  "no partitions" rather than failing to draw (73eb01c).
- The desktop's own settings, from its right-click menu: a backdrop choice that is written back to
  the session, and an icon density that stays with this window (4d1ce31).
- Desktop icons can be dragged into place — onto another icon to take its slot, or onto the
  wallpaper for the end of the grid — and the arrangement is remembered per session, with "Reset
  icon layout" in the desktop's own menu putting the default order back. The taskbar now ends in a
  clock, and clicking it opens the system panel (ab096c1).
- The desktop is now an operating-system shell, modelled on the reference product this round
  studied: a 23px status bar over the wallpaper, sticker-like icons, a full-screen application
  starter, floating windows that move, resize, minimise and maximise with the maximised one filling
  the desk, and a floating taskbar with one cell per open window and a running dot under the one in
  front. A terminal opened from the desktop lives in a window on it rather than in the tab strip,
  a file browser window opens a browser of its own and closes it with the window, and the monitor,
  system panel and trash are drawn inside windows (fdb5dd8, 00f9d80, f1f4a25). The desktop's own
  right-click menus take the reference's teal sheet with white rows; every menu opened elsewhere
  keeps the application's card (ddd1146).
- A desktop icon's **Properties** is a real card now rather than a disabled placeholder: what the
  icon is, what it opens, and — for a shortcut — the path it stands for, with "open the folder",
  "copy path" and "remove from the desktop" beside it (86e611b).
- The desktop's **Docker manager**: the machine's own Docker engine, opened over the connection the
  desktop already holds and closed with the window. Containers with their state and ports, the
  engine's stats, images, a container's logs and a container terminal — all of it the container
  workspace the application already had, now standing on the desktop as an application (c800bd1,
  6802f6d, 0ead797).
- A **transfer manager** window on the desktop: everything this session is moving, in one place,
  with each transfer's progress and stop (6802f6d).
- Motion polish on the desktop: a window settles into place when it opens and folds away before it
  is removed (its tab and engine go with it), a double-click on a title bar is the maximize
  button's other face, icons press back, and a system-wide reduced-motion request turns the
  decoration off without touching any state (0ead797).
- A **forwards manager** on the desktop: the forwards somebody opens while the desktop is up,
  listed with their mode, binding, destination and connection count, an add form that teaches the
  three shapes with scenario sentences, and a stop behind a question (f8dab9e, ef4ea1e, ee5eb35).
- A **log tracker** on the desktop: follow a file on the machine line by line (`tail -F` under the
  hood, the path quoted and gated), a stream that sticks to the bottom until somebody scrolls up,
  and a window nobody is watching stops reading - resuming may miss lines, and the copy says so
  (f8dab9e, ef4ea1e, ee5eb35).
- **Batch execution** as a desktop window: pick the hosts, write the command, read the risk verdict
  before it runs (ef4ea1e, ee5eb35).
- The system panel reads further: each service's boot state with a switch to enable or disable it
  (the states a unit file refuses are shown rather than offered), the account's crontab, the last
  twenty logins including the machine's own reboots, the firewall's state from ufw or firewalld,
  and a usage ring per mounted file system (1e7a147). A browser host older than this build answers
  the overview without the newer lists, and those sections say so instead of blanking the panel.
- A Kubernetes cluster whose address is the machine itself is reached directly rather than through
  the system proxy, which cannot reach this machine's loopback and answered instead with its own
  error (f1f4a25).
- The desktop's own settings grow the parts a desktop actually has: doors that can be checked out
  of the icon grid (home and the trash stay — they are not anybody's to hide), a taskbar that sits
  at the bottom or the middle of the desk as chosen, and screen-reader labels on every taskbar
  control (a14acc7).
- The desktop reads its doors from one table: the icon grid, the starter sheet and the taskbar now
  name, glyph and colour each door from the same list, so the Docker door is one picture everywhere
  and a door added to the table appears on every surface at once (3039854).
- The forwards manager grows the third shape: a **remote forward** (`ssh -R`) opens its port on the
  server, answered by a service of this machine (c1bcf75, 5e33e54). The add form reads its fields in
  the reverse direction and says so in its own scenario sentence, and the list draws a remote forward
  with its kind named and the arrow pointing home.
- The forwards window asks what the gate wants answered: where the policy matrix raises a question
  about an open — a remote forward always, a bind other machines could reach where a layer says so —
  the window puts it in a dialog naming what the forward exposes, and the answer rides the resend.
  A matrix set to deny still refuses, and loosening it is the only way past a denial (9d686e9,
  4c5802e).
- The forwards list keeps itself current: a forward a terminal brought up, or one stopped from
  another surface, arrives and leaves the reading on its own, with the refresh button still there
  for the asking (5e33e54).
- A **services window** on the desktop: the TCP ports the host is listening on, each with the
  process behind it, and a way in from every row — a tunnel opened to a free port here (the same
  gated `forwards.open` the forwards manager sends), or this machine's browser pointed at the local
  end of that tunnel. A host that names no listeners — or answers the older shape without the list
  at all — says so instead of drawing rows (e47cf22, ab17850).
- The file panel grows a search field: a compact box at the strip's end filters the directory it
  has already loaded by name, however it is capitalised, with the match count beside it and its
  own sentence when nothing matches; the field is session state — clearing it hands the whole
  directory back, and walking into another directory empties it (c086a1b).

#### Fixed

- The starter sheet's tiles are drawn at the same plate opacity as the icon grid and the taskbar,
  which is what the "same tone everywhere" contract always said and the sheet quietly rounded off.
- A system panel or trash window left open when the connection drops no longer hangs there as an
  empty frame: it says the machine is not connected and offers the reconnect, the same sentence the
  terminal window has always answered with (f7e02da).
- Deleting one trash entry for good no longer runs straight from its icon: the question emptying
  already asks is there for this verb too, naming the entry, and only the answer carries the
  acknowledgement the policy matrix needs (928b67e).
- The system panel no longer answers a stricter matrix's question for people: start, restart,
  enable and disable travel unacknowledged, so a layer raised to Ask is met with the shell's
  refusal naming the rule rather than a silent yes (928b67e).

- The desktop's icons answer the mouse again: the layer that holds the application starter covered
  the whole desk and took every click even while the sheet inside it was closed and inert. The
  layer is now click-through, and the taskbar's side margins narrow with a narrow window instead of
  leaving a sliver of bar (5fb0c12).

### 中文

桌面工作台版本。Linux 桌面长成完整的操作系统外壳——浮动窗口、启动器、任务栏、小部件、壁纸、回收站、Docker 管理器、转发、服务、日志、批量执行——整个桌面可以移交给系统浏览器（仅本机回环地址可达）。Docker 窗从头到尾说参考管理器的语言：事件流驱动的列表、带模板的创建向导、批量操作、带通知分组的更新巡检、清理中心、卷页、升级事务、受重建闸门保护的 Compose YAML 编辑，以及日志的搜索、合并、复制与下载。界面的图表统一到一套六原语词汇与一条阈值。在这之下，SSH 连接学会管好自己的会话名额：带 events 流优雅让位的预算，以及第一条连接将满时骑上第二条连接的承载池。

#### 新增

**承载与预算**

- **连接池：** 一个主机会保有一组连接（按主机、端口、账号、凭据种类、路由为键）；每个新通道落在剩余名额最多的连接上，第 8 个通道触发第二条连接而不是占走最后一个名额——上限三条，死连接按首次遇到的死亡标记下线并用同一钉选键与已存凭据原位补满，空闲连接在下次发放时关闭；事件流永不路由、永不扩容（8796e26、75ac7b5）。
- **通道预算：** 连接给每个打开的会话通道按用途（events、日志、pty、exec）记账，通道结束时释放；越过上限 8 的打开在到达服务器前就被拒绝，信封写明算术与持有者；预算满且持有者含事件流时先关它、把名额让给新的请求（4ca2007）。
- **容器工作台接入预算：** 合并日志视图先问剩余名额，只开装得下的流（锚点流总是尝试，宾客按面板写明的裁剪）；让位的事件流用结束事件通知界面，界面改为每十秒读一次列表、在提示条说明、把重连留给人（14635b6）。
- **预算行为用探针钉住：** lab 测试证明计数跟随持有流到其结束、超上限的打开到不了服务器、满预算让位并移交名额；界面测试证明让位降级到十秒刷新且不自动重抢、非预算拒绝保持退避、合并只开装得下的量（b34b87c）。

**Docker 管理器（参考语言）**

- **事件流自动跟进：** 引擎自己的事件流喂列表，一阵变动落定后自读，流回来即强制全量对齐；无能力位的引擎保持手动刷新且绝不被轮询（204198b、057958f）。
- **日志流跨重启自愈：** 跟踪因容器停止而结束时，抽屉盯着列表等它回到运行态并自动重开、等待期有提示；连续三次重开一行都没收到就把视图交还给人（057958f）。
- **操作幂等：** 迟到的容器操作是「带名字的成功」而不是错误——引擎早已落定的 stop/remove、与自己赛跑的 pause，全管道回答 AlreadySatisfied；同一写操作的第二次点击遇到第一次调用（204198b、057958f）。
- **healthcheck 徽标：** 容器行在状态旁画出引擎的健康判定（ps 加 `.Health` 列；无 healthcheck 时不上线），概览把运行中容器的失败判定计入不健康（204198b、057958f）。
- **批量操作：** 勾选即成批——start 立即执行；stop/remove 一次确认、后果对整批说明；每行等待时有自己的加载词；引擎的回答归一成一份汇总——成功、已达标、被拒并点名前十条（37acbb1）。
- **镜像更新列三态：** 未检查/已是最新/有新版本；页面自己的「检查更新」按钮分批扫每个引擎能问的镜像，进行中按钮上读计数、列表全程可用（37acbb1）。
- **更新通知：** 巡检发现新版本时通知中心按自己的镜像分组收一条；重跑巡检不重复说（37acbb1）。
- **清理中心：** 引擎的 `system df` 读数先行——四行各写占用与可回收——分级 prune 与它们会改变的数字并排，卷默认不勾且警告写在旁边；每个破坏性动词只过页面自己的确认，一个被拒的类别不拦其余，跑完重读算术就是回执（d742917）。
- **卷页：** 名称、驱动、挂载点、daemon 肯给的大小——页面无任何创建入口；仍被容器挂载的卷被引擎拒绝，引擎原句留在条栏上（d742917）。
- **一键升级事务：** 行菜单的「升级」先拉镜像引用，拉取未回答前不发生任何破坏——失败或已是最新都让旧容器安然无恙——然后停、删、按 inspect 逐项回读的参数创建替换；删除之后的失败保留原请求供重试，原镜像还在引擎上可手动回退（d742917）。
- **引擎生命周期词：** `system df` 与 `volume ls` 为读，分级 prune——已停容器、未挂载卷（裸命令、永不 `--all`）、悬空构建缓存、一次一个具名卷——每个破坏性动词都带 acknowledged 旗标与自己的日志条目，卷能力位在引擎打开时探测一次，升级携带 `run --entrypoint`（22dfd8f）。
- **镜像 tags：** 镜像抽屉列出仓库的 tags——每 tag 一行带大小与日期，穿着更新列自己的三态；巡检分几条车道问 registry，没人问过的 tag 读作未检查，引擎的回答经既有桥接走一条只读 `image_tags`（b91320a、bf5b421）。
- **层视图读数：** 层序号与每个大小进数字轨道，命令保持等宽（bf5b421）。
- **创建向导模板：** 第一步把一组答案存成命名模板，按 clone 的方式回填，可在架上应用或删除——本地明文存储且文案说明这一点，clone 询问仍是更强的预填（4eed753）。

**日志三大件**

- **搜索：** 查询按字面或正则读，命中画标记、字段旁读 n/m、上一步/下一步回环并滚到命中行——流从不因搜索重启，搜索运行时到达的行当场参与匹配，引擎拒绝的正则在字段旁说明而不是抛出（7384f70）。
- **合并视图：** 最多四个容器并成一个视图，每行由写它的容器加前缀、按来源配色，前缀可开关，结束的宾客标记 ended 而其余继续（7384f70）。
- **复制全部与下载：** 交出的就是屏上的——只含已收行、按视图的过滤来、合并行带前缀——下载按来源容器与日期命名（7384f70）。
- **Compose 按服务过滤：** 服务从行自己的 `name |` 前缀读进下拉，前缀按服务配色，没话可说的服务如实说明而不是画成空白（7384f70）。

**桌面工作台（Linux 桌面）**

- **新连接类型「Linux 桌面」：** 前页即桌面工作台的 SSH 会话——系统卡、文件快捷入口、可进终端/文件浏览器/监控页的条目、确认与策略矩阵之后的电源动作；底下仍是普通 SSH 会话（00c2c5a 等）。
- **成为操作系统外壳：** 壁纸铺满标签、图标网格、双击/回车开图标、任务栏与电源动作；启动器、可移动可缩放可最大化的浮动窗口、桌面上的终端/文件/监控/系统面板/回收站窗口（fdb5dd8 等）。
- **回收站：** 走机器已有的 freedesktop 布局、全程经会话自己的文件通道——不装任何东西。条目可放回、彻底删除、整桶清空（确认与策略矩阵）。
- **更正（2026-11-28）：当前构建中「文件浏览器删除默认入回收站」不成立。** 设置项在、默认值也是 `trash`、旁边有直删选项，但删除链路从不读它——文件浏览器里的删除仍然直接把文件删掉，`trash_move` 命令在界面上没有任何调用点。上面说的回收站窗口是真的，没接线的是「默认入回收站」这条路由。修复已立项并在收口期进行中（见 `docs/开发计划/20261128-2310-linux桌面收口与优化-开发计划.md` 的 D-1 行；设置写在 `apps/desktop/src/stores/preferences.ts:211`，不读它的删除路径经 `apps/desktop/src/stores/files.ts` 的 `removeMany`）。该车道落地后本条目会换成已交付的事实。
- **系统面板：** 服务（systemd 状态、启停开关）、块设备树、账户、接口与路由、journal 尾部、防火墙状态、每挂载点的用量环；crontab 与最近二十次登录（1e7a147）。
- **桌面 Docker 管理器：** 机器自己的 Docker 引擎，随桌面连接开关；容器/镜像/日志/容器终端（c800bd1 等）。
- **转发/服务/日志跟踪/批量执行四个桌面窗：** 三种转发形状与策略闸问答、监听端口与开通道入口、`tail -F` 跟踪、多主机批量（f8dab9e 等）。
- **浏览器承载：** 标签的动作把桌面移交给系统浏览器——仅本机回环可达、每次运行一个随机令牌、应用侧收成托管卡；字节仍在移动时离开页面会先问（5e5b255、2d94d22）。
- **创建向导：** 三步（基本/高级分区卡/审阅）、逐行即时校验、创建后启动、高级七字段全部到达请求（39fae03、699ea39、3b86ae5）。
- **网络页与 Compose 页：** 网络的创建表单（CIDR/网关即输即查）与在用拒绝原句；Compose 的项目状态、创建向导、up/down/restart 的谨慎闸与日志窗（9c18ef3、6254720）。
- **Clone/Monitor/详情：** 行菜单的 Clone 按 inspect 预填且副本不启动；Monitor 对话框只在被看时采样并画出三线；详情加标签分节（17883b0、da714bf）。
- **通知中心：** 传输完成/失败、日志流结束、容器任务结束、电源回执按分组落进铃铛（a388faa）。
- **空态插画与浅色主题：** 每种空场景一幅线绘插画三档尺寸；工作台令牌分浅色默认与深色两套，壁纸上的字保持固定白（7b4c618、75da8ca）。

**图表与三态**

- **六原语词汇：** 条行、面积、环、迷你条、状态瓦片、widgets 趋势条——全部取主题令牌、全部走唯一阈值（90 琥珀、95 红）（0a29895）。
- **监控面板占用条首次按档染色；** 系统面板磁盘环补琥珀档；Docker 三趋势从折线改面积、内存线按读数取档（0a29895）。
- **监控窗重构：** 主机名下的状态带、CPU/内存趋势图、处理器占比条组、磁盘分级容量条、swap 环——静态细节降到首屏之下（045c94f）。
- **图表不撒谎：** 历史只在样本到达时生长、量不出间隔不发点、未应答的主机有空态与立即重试（045c94f）。
- **面板三态：** 系统面板摘要行与失败过滤、服务窗骨架/失败重试/空态去转发、日志窗行/秒频率条、转发窗状态灯与空态聚焦表单、批量点灯统一、回收站数字轨道、传输行速率（1998c42）。

**文件与批量面板的记忆**

- **文件面板记住习惯：** 上次排序、**最近**目录菜单、类型筛选条——设备侧、每会话（1eb6cfb）。
- **批量历史：** 命令历史设备侧记录、弹层一键回填、上下键游走（7ae6366）。
- **传输失败汇总：** 失败集中一个对话框点名前十、逐个重试；头部「完成 N / 剩余 M」计数（77e98b9）。

#### 修复

- **健康列改名双向回退：** `.Health` 被 v29 引擎拒绝时改问 `.HealthStatus` 并记住，旧引擎反过来拒绝 `.HealthStatus` 时退回 `.Health` 并忘掉记忆——每条路最多重试一次，两种拒绝靠字段名边界区分、互不误判，切命名空间时重新探测而非沿用旧引擎的答案（95637ffc）。
- **卷页通道预算拒绝说出算术与出路：** 卷页改用预算专用渲染，显示 held/limit 与「先关闭部分日志流/终端再试」，并保留预算自己的 detail——此前通用的「会话名额已被占满」既不说连接多满、也不说怎么办（304a6633）。
- **Docker v29 改名健康列：** 模板里 `.Health` 被拒时用改名后的列再问一次并记住引擎口味，窗口打开即满而不再是拒绝横幅（3de88aa）。
- **无判定的命令不再止于「运行时拒绝 docker ps」：** 通道先于退出状态结束会在信封上标记，幂等读同连接再问一次（改变引擎的动词绝不重复），横幅与连接失败块把引擎原话画在摘要句下一行（c811b1d）。
- **窗口回桌不再悬在桌外：** 最大化恢复与最小化显示都把记忆几何钳进当前工作区——转发窗半截标题与桌面变小两种情形都整窗落地（4c96c4b）。
- **设置关闭三问与按钮动词一致**（保存并关闭/放弃修改/留在当前页面，双语）（39eef29）。
- **批量窗空列表说明真实原因**（库为空 vs 全是非批量会话）并给出打开会话编辑器的入口（987fba8）。
- **日志跟踪窗的跟踪按钮**改用桌面 accent 主按钮（ab94ff3）。
- **标题栏在设置页上下文也保持无障碍名**，标签条按钮补 `aria-label`（66535c6）。
- **终端连接不再被自己的监控赶出通道：** 超时或被拒而放弃的命令现在发送 Close，服务器释放名额而不是握到整条连接死——「无法打开或使用 SSH 通道」的根因（3dce0a6）。
- **监控退避而不是撞墙：** 拒绝通道的主机按 10s 倍增至一分钟上限的节奏再采样，每连接同时只一个采样（3dce0a6）。
- **断线重连指数退避**（2s 起倍增至 30s 封顶带抖动），立即以失败计数与剩余秒数作答（3dce0a6）。
- **拒绝通道有自己的错误码**（SSH-CHANNEL-REFUSED），界面说得出是什么错（3dce0a6）。
- **小部件跳拍：** 上一个采样未回来就跳过本拍，不再每拍叠一条命令（3dce0a6）。
- **创建入口回到容器页工具栏**、桌面容器行自带五个操作按钮、内存列、日志行内打开、传输窗空态说明、内存采样等连接打开、滚动条/文件树边框/侧栏标签/VMware 分隔符修复。

#### 说明

- 浏览器版随同一 release 提供 amd64 与 arm64 归档。
- 安装包未做代码签名，macOS 构建未公证。本项目尚未经过安全审计。
- 加速源（registry mirror）写入未实施：触及 security-model 不变量，须先过 PIP。


From 0.4.0 each release is written in both languages under one version heading. The GitHub release
body uses the Chinese part; the update manifest keeps both and the application shows the one its
interface is speaking. Older releases stay as they were published.

从 0.4.0 起，每个版本在同一个版本标题下同时写中英文。GitHub Release 正文使用中文章节；更新清单保留两种语言，应用按界面语言显示。更早的版本保持发布时的写法。

## [0.7.1] - 2026-11-26

### English

Text editing fixes for files and Kubernetes YAML. Tab now indents text, selected lines can be
indented together, and files can be saved from the keyboard without closing the editor. (#20)

#### Added

- **Editor preferences:** choose an indentation width from 1 to 8, spaces or tabs, and automatic
  indentation for new lines. Defaults are four spaces with automatic indentation off. Kubernetes
  YAML always uses spaces for new indentation. Changing a preference keeps the draft, selection
  and undo history.
- **Editor shortcuts:** `Mod+S` saves a file and keeps it open, `Mod+Enter` saves and closes it,
  and `Esc` closes it with the existing unsaved-change confirmation. `Mod+Shift+M` or the editor's
  footer button switches Tab to keyboard focus navigation. The shortcuts can be reassigned in
  settings; `Mod` is Command on macOS and Ctrl on Windows and Linux.

#### Fixed

- **Tab edits text:** Tab inserts indentation at the cursor or indents selected lines;
  Shift+Tab removes indentation. A selection ending at the start of the next line leaves that
  line untouched. The file editor and both Kubernetes YAML editors support undo and redo.
- **Saving protects the draft:** repeated save requests cannot overlap, a failed save keeps the
  draft, and a delayed read or save from an earlier file cannot replace or close a newly opened
  file. The original LF, CRLF or CR line endings are preserved when saving.
- **Paste stays in the editor:** pasted text goes into the draft. Pasting while the editor is
  read-only or saving does not start a file upload.

#### Notes

- The installers are not code-signed and the macOS build is not notarized. This project has not
  had a security audit.

### 中文

修复文件与 Kubernetes YAML 的文本编辑体验。Tab 可以缩进文本，选中多行可以一起缩进，文件也可以通过快捷键保存并继续编辑。（#20）

#### 新增

- **编辑器设置：** 缩进宽度可选 1–8，支持空格或 Tab，并可开启换行自动缩进。默认使用 4 个空格、关闭自动缩进；Kubernetes YAML 的新缩进始终使用空格。修改设置会保留草稿、选区和撤销历史。
- **编辑器快捷键：** `Mod+S` 保存文件并继续编辑，`Mod+Enter` 保存并关闭，`Esc` 关闭时保留原有的未保存确认。`Mod+Shift+M` 或编辑器底部按钮可切换 Tab 焦点导航。快捷键可以在设置中重绑；macOS 的 `Mod` 为 Command，Windows 和 Linux 为 Ctrl。

#### 修复

- **Tab 正确编辑文本：** 光标处插入缩进，选区按行缩进，Shift+Tab 反缩进；选区结束在下一行行首时，不会多处理该行。文件编辑器与两处 Kubernetes YAML 编辑器都支持撤销和重做。
- **保存保护草稿：** 重复保存不会并发执行，保存失败保留草稿，旧文件的延迟读取或保存结果不会覆盖、关闭后来打开的文件。保存时保留原文件的 LF、CRLF 或 CR 换行风格。
- **粘贴留在编辑器内：** 文本粘贴进入草稿；编辑器只读或正在保存时，粘贴不会误触发文件上传。

#### 说明

- 安装包未做代码签名，macOS 构建未公证。本项目尚未经过安全审计。

## [0.7.0] - 2026-11-25

### English

Terminal splits and input broadcasting. A tab can now hold several independent terminals, and
selected panes can receive the same keyboard input, pasted text and command input.

#### Added

- **Split terminal tabs:** split left/right or above/below, nest splits, drag the dividers, move
  an existing terminal into a split, or return a pane to its own tab. Maximizing, restoring and
  closing one pane keep the other terminals running and preserve their scrollback. Local and SSH
  terminals can share a tab. (#19)
- **Broadcast input to selected panes:** choose at least two connected panes in the current tab,
  then start broadcasting. Keys, Chinese text input, paste, accepted completions and command input
  go to those panes; an unselected pane keeps independent input. The toolbar names the targets,
  and each participating pane shows a broadcast icon. Broadcasting starts off and stops when the
  targets change, a selected connection ends, the tab changes or the vault locks. Risky commands
  sent from the command input bar retain the existing multi-terminal approval.
- **Pane shortcuts:** `Mod+Shift+E/O` split right/down, `Mod+Shift+]/[` move focus between panes,
  `Mod+Shift+Z` maximizes or restores a pane, and `Mod+Shift+X` closes the current pane.

#### Fixed

- **File panels stay with their terminal:** each pane's file browser uses its own terminal
  connection, so closing a sibling does not break it. A broadcast `cd` updates the file panels
  of every target that receives it; file-panel actions keep their own target.
- **Input order and encoding stay consistent:** keyboard input and command sends use the same
  per-terminal queues, including completion and directory tracking. Each target uses its own
  encoding and backspace settings, and shared commands are encoded separately for each shell.
- **Dependency security fixes:** update `cookie` to 0.18.3 and `url` to 2.5.9 to include their
  published security fixes.

#### Notes

- Splits and broadcasting need no extra software on the remote host. Reconnecting starts a new
  shell; remote session persistence and sharing one shell between people are not included.
- The installers are not code-signed and the macOS build is not notarized. This project has not
  had a security audit.

### 中文

终端分屏与输入广播。一个标签内可以放多个独立终端，也可以选择其中的窗格，同步发送按键、粘贴和命令栏输入。

#### 新增

- **终端标签支持分屏：** 左右或上下拆分、任意嵌套、拖动分隔线调整比例，也可以把已打开的终端移入分屏或移回独立标签页。单个窗格支持最大化、恢复和关闭，其他终端继续运行，滚屏保留；本地终端与 SSH 终端可以放在同一个标签内。（#19）
- **向选中窗格广播输入：** 在当前标签选择至少两个已连接窗格，再启动广播。按键、中文输入、粘贴、接受的补全和命令栏输入同步发送；未选中窗格保持独立。工具条显示目标名称，参与窗格带广播图标。广播默认关闭，修改目标、目标断开、切换标签或锁库时停止。命令栏中的危险命令保留原有的多终端风险确认。
- **窗格快捷键：** `Mod+Shift+E/O` 向右或向下拆分，`Mod+Shift+]/[` 切换窗格，`Mod+Shift+Z` 最大化或恢复，`Mod+Shift+X` 关闭当前窗格。

#### 修复

- **文件面板绑定自己的终端：** 每个窗格的文件浏览器使用所属终端连接，关闭兄弟窗格不会使它失效。广播 `cd` 后，收到输入的目标文件面板会同步跟随；文件面板自身的操作仍只作用于所属终端。
- **输入顺序与编码保持一致：** 键盘输入和命令发送共用各终端的队列，补全与目录跟踪也按同一顺序处理。各目标使用自己的编码和退格设置，共享命令分别编码后发送。
- **依赖安全修复：** `cookie` 升级到 0.18.3，`url` 升级到 2.5.9，纳入已发布的安全修复。

#### 说明

- 分屏和广播不需要远端安装额外软件。重连会启动新 shell，本版不包含远端会话持久化或多人共享同一个 shell。
- 安装包未做代码签名，macOS 构建未公证。本项目尚未经过安全审计。

## [0.6.1] - 2026-11-22

### English

The update-path release. A download that loses its connection now tries again on its own, a failed
download is reported as one instead of an install failure, and a failed attempt no longer leaves a
percentage behind that never arrived.

#### Fixed

- **A dropped connection no longer ends the update:** the archive download retries twice on its own
  (two seconds, then five) when the connection refuses, resets or breaks mid-body — the flaky-route
  case, where the next try is a new connection and usually lands. A server answer (a 403, say) or a
  signature mismatch is not retried: downloading the archive again would not change the answer.
- **A failed download says so:** the download and the install used to share one error, so a
  connection broken at 99% was reported as "the update could not be installed." Downloads now carry
  their own `UPDATE-DOWNLOAD-FAILED` with a message that names the network.
- **A failed download leaves no percentage behind:** the button used to keep the last count on
  screen, so a download broken at 96% — or rounded up to 100% — sat there looking finished next to
  a failure. The count goes with the attempt now, and a retry starts from zero rather than
  inheriting bytes it never received.

### 中文

更新链路的修复。下载断了连接会自己再试，下载失败按下载失败来说而不是安装失败，失败之后按钮上也不留着没有真正到达的百分比。

#### 修复

- **连接断了不再结束更新：** 安装包下载遇到连接被拒、被重置或中途断开时自动重试两次（隔两秒、再隔五秒）——这类失败几乎都是线路抖动，下一次连接通常就通。服务器明确拒绝（比如 403）或签名验证不过不重试：再下载两次也不会改变答案。
- **下载失败按下载失败说：** 下载和安装以前共用一个错误，下载到 99% 断线会被报成“无法安装这次更新”。下载现在有自己的 `UPDATE-DOWNLOAD-FAILED`，文案直接说明是网络中断。
- **失败之后不留百分比：** 按钮以前停在最后一次的计数上——96% 断线（或四舍五入成 100%）的失败看上去像下载完成。计数跟着尝试走，重试从零开始，不继承没收到过的字节。

## [0.6.0] - 2026-11-22

### English

The appearance and file-tree release. The terminal preview on the settings page now draws every
appearance setting it sits beside, scheme imports understand seven more formats, and the file
manager's tree answers a double click. The fixes carry on where 0.5.1 stopped: a folder dragged
into the panel arrives as a whole tree, and a terminal selection stops even when the mouse-up never
reaches the pane.

#### Added

- **The preview draws everything it sits beside:** cursor style, blinking and the unfocused cursor
  (the last row draws a second cursor, because the unfocused style is a setting of its own), whether
  bold uses bright colors, minimum contrast, and how a search match is shown. Minimum contrast
  blends toward white or black in small steps by the WCAG luminance definition, and reads hex,
  `rgb()` and the palette's `oklch()` tokens, so a scheme that follows the interface palette
  previews in both of its modes. Match highlighting runs the same rule engine the terminal pane
  uses, so the preview and the terminal never draw one rule differently. The preview is pinned to
  the top of its page now and scrolls with it.
- **Scheme imports speak seven more formats:** Kitty, Ghostty, Alacritty, Warp, WezTerm and
  Konsole, plus VS Code's prefix keys and nested containers. Each parser reads only its own shape,
  and the red line that refuses a scheme missing any of the sixteen colors is unchanged. Every
  format was checked against the official exports of iTerm2-Color-Schemes (WezTerm now exports
  TOML; the older Lua wrapper still parses).
- **The import dialog is two steps:** recognition first shows a named preview, where a scheme can
  be renamed or dropped one by one, and only confirmation writes anything. A name comes from the
  scheme itself, then the file name without its extension, then a localized fallback — a pasted
  scheme without a name is no longer anonymous.
- **Picking a file is native:** the dialog opens on the Rust side, and only the file name and its
  text cross the boundary — the path never leaves the process, the same rule as the other native
  dialogs. Reading is capped at 1 MiB and must be valid UTF-8; a file that cannot be read reports
  the new `SCHEME-IMPORT-UNREADABLE` with the reason and without the path. In the browser the same
  command opens the page's own file picker.
- **The tree answers a double click:** a directory's name and icon are the larger branch toggle,
  while a single click still navigates. A double click no longer navigates twice, and a slow
  response above the root no longer overrides the collapse.

#### Fixed

- **A dropped folder arrives whole:** the entry point used to treat a folder as "not a file" and
  filter it, so subfolders had to be created remotely by hand first. Drop and paste now accept
  files and folders together; a batch that contains folders is packed into one archive and unpacked
  remotely by `tar xzf` — the per-file channel cannot express a tree — and the packing itself was
  fixed to recurse: `append_path_with_name` writes a single directory header and stops.
- **A drop error keeps its meaning:** the event's error payload is a plain JSON envelope, not a
  `ShellError` instance, and the fallback wrapped it into `APP-INTERNAL`. Normalizing it first keeps
  the real code and its message. A live test drops a folder with a subfolder and checks every file
  lands on the real server.
- **The tree toggle survives side docking:** docking the panel left or right used to take the
  file-tree switch away. It is back in the action row, folds away with it on a narrow panel, and
  stays reachable through the overflow menu.
- **A selection stops when the release is lost:** xterm kept extending a drag when the mouse-up
  never reached the pane — a button released outside the window left the selection growing under a
  key that was already up. The drag now finishes on the pointer release or the first movement
  without a pressed button, keeping the selection made so far. (#16)

#### Notes

- The vault schema is unchanged (15). 0.6.0 installs over 0.5.1 without touching the vault.
- The installers are not code-signed and the macOS build is not notarized. Nothing in this project
  has had a security review.

### 中文

外观与文件树的版本。设置页的终端实时预览把它旁边的每一项外观设置都画了出来，配色方案导入认识七种新格式，文件管理器的目录树会响应双击。修复接着 0.5.1 的方向：拖进面板的文件夹整棵树到达远端，鼠标释放丢失时终端选区照样停止。

#### 新增

- **预览画出它旁边的每一项：** 光标样式、闪烁与非聚焦样式（末行另画一个非聚焦光标，因为那是独立的一项）、加粗是否用亮色、最小对比度，以及命中显示方式。最小对比度按 WCAG 亮度定义朝白或黑小步混合，解析 hex、`rgb()` 与调色板 token 的 `oklch()` 三种来源，跟随界面色板的方案两种模式都能预览。命中高亮复用终端面板的同一套规则引擎，预览和终端不会对同一条规则各画各的。预览现在吸顶，随页面一起滚动。
- **配色导入认识七种新格式：** Kitty、Ghostty、Alacritty、Warp、WezTerm 与 Konsole，外加 VS Code 的前缀键与嵌套容器。每个解析器只认自己的形状，十六色缺一整条拒绝的红线不变。各格式的形状都按 iTerm2-Color-Schemes 的官方导出核对过（WezTerm 现在导出 TOML，旧的 Lua 包装仍然能解析）。
- **导入弹窗改为两段式：** 识别后先给命名预览，可以改名或逐条丢弃，确认才写入。名字依次取方案自带的名字、去扩展名的文件名、本地化兜底——粘贴进来的无名方案从此有名字。
- **选文件走原生对话框：** 弹窗在 Rust 侧打开，只有文件名和文本越过边界——路径不出进程，和其他原生对话框同一条规则。读取限 1 MiB 且必须是合法 UTF-8；读不出来报新错误码 `SCHEME-IMPORT-UNREADABLE`，带原因、不带路径。浏览器里同一条命令打开页面自己的文件选择器。
- **目录树响应双击：** 目录的名称和图标成为更大的分支开关，单击仍然导航。双击不再导航两次，根目录之上的慢响应也不会盖掉收起状态。

#### 修复

- **拖进来的文件夹整树到达：** 入口此前把文件夹当“不是文件”过滤掉，远端的子目录只能手工先建。drop 与粘贴现在同时收文件和文件夹；带文件夹的一批打进一个归档、远端 `tar xzf` 解开——逐文件通道表达不了目录树——打包本身也修好了递归：`append_path_with_name` 对目录只写一个目录头就停。
- **drop 的错误保留真实含义：** 事件的错误负载是普通 JSON 信封而不是 `ShellError` 实例，兜底把它包成了 `APP-INTERNAL`。先归一化再报错，真实错误码与文案得以保留。live 新增一条：拖入带子文件夹的目录，逐个文件在真服务器上落地。
- **侧停靠不再吞掉文件树开关：** 面板停靠到左右时此前拿走了文件树切换。现在回到操作行，窄面板随宽度折叠，更多菜单里始终可达。
- **释放丢失时选区照样停止：** xterm 在鼠标释放没到达面板时会继续扩展拖拽——在窗口外松开的按键，会让选区在已经松开的按键下继续生长。拖拽现在在指针释放或第一次无按键移动时结束，保留已选中的部分。（#16）

#### 说明

- 保险库 schema 不变（15）。0.6.0 可以直接覆盖安装 0.5.1，不碰保险库。
- 安装包未做代码签名，macOS 构建未公证。本项目尚未经过安全审计。

## [0.5.1] - 2026-11-20

### English

The background picture release. An installed 0.5.0 made the window's surfaces translucent and then
painted nothing behind them: the shipped content-security policy did not allow the `blob:` URL the
picture is drawn from, and `tauri dev` never saw the policy because its page comes from the Vite
server. The cards that stayed opaque on a wallpaper page now follow it, the screen somebody unlocks
on included.

#### Fixed

- **The installed build draws the background picture:** `img-src` in both the shipped and the dev
  policy allows `blob:`, and a guard test holds the directive against the wallpaper's own URL. The
  failure was invisible outside an installed build, the same way the terminal's stylesheet policy
  was in 0.1.0.
- **Page-level cards follow the picture:** the home page, the container and Kubernetes overviews
  and the unlock card now use the quieter surface the settings rows use, so the picture shows
  through them. Dialogs, drawers and popovers stay opaque, as they carry text over whatever is
  behind them.
- **The workspace rows wear the session list's marks:** the quick start rows draw the connection's
  own mark, the host's system mark, a monitor for a VMware session, or a terminal otherwise. The
  trailing terminal glyph is gone: it was drawn on every row, including rows that never open a
  terminal, and read as a second button inside the row's own.

#### Notes

- The vault schema is unchanged (15). 0.5.1 installs over 0.5.0 without touching the vault.
- The installers are not code-signed and the macOS build is not notarized. Nothing in this project
  has had a security review.

### 中文

背景图片修复版本。安装版 0.5.0 会让窗口表面变透明，却什么都画不出来：发布用的内容安全策略不允许绘制背景图所用的 `blob:` 地址，而 `tauri dev` 看不到这条策略——它的页面来自 Vite 服务器。在壁纸页面上仍保持不透明的卡片现在会跟随壁纸，包括解锁界面的卡片。

#### 修复

- **安装版能画出背景图：** 发布策略与开发策略的 `img-src` 都允许 `blob:`，守卫测试会拿壁纸自身的地址校验这条指令。这个故障在安装版之外是看不见的，和 0.1.0 里终端样式表策略的问题同一个道理。
- **页面级卡片跟随壁纸：** 首页、容器概览、集群概览和解锁卡片改用设置页的行所用的更安静的表面，背景图可以透出。对话框、抽屉和浮层保持不透明，它们要在任何背景上承载文字。
- **工作区的行与会话列表使用同一套标记：** 快速开始行显示连接自身的标记、主机系统标记、VMware 的显示器，其余为终端。右侧的终端图标已删除：它画在每一行上，包括根本不会打开终端的行，而且看起来像行内的第二个按钮。

#### 说明

- 保险库 schema 不变（15）。0.5.1 可以直接覆盖安装 0.5.0，不碰保险库。
- 安装包未做代码签名，macOS 构建未公证。本项目尚未经过安全审计。

## [0.5.0] - 2026-11-20

### English

The compatibility and file-management release. A terminal can speak UTF-8, GBK or GB18030 per
session, an OpenSSH `ProxyJump` chain is followed with every hop's key verified, and the file
manager is rebuilt around the reference's compact listing: type drawings, three columns by default,
a remembered tree and column choice, and a position switch inside each half of the panel.

#### Added

- **Session encoding:** an SSH or Telnet session chooses UTF-8, GBK or GB18030 on its own. Output is
  decoded as a stream, so a character split across two reads is completed instead of drawn as two
  replacement marks; input in another encoding is converted on the host side.
- **Backspace per session:** an SSH session can send Ctrl+H instead of DEL for Backspace.
- **ProxyJump:** a session that names an OpenSSH alias follows the file's `ProxyJump` chain —
  comma-separated hops, `user@host:port`, bracketed IPv6, `none` — recursively, outermost hop
  first. Every hop is probed and compared against the known keys before it authenticates. Saved
  jump hosts still take precedence, and a hop uses its own `IdentityFile` when its Host block names
  one.
- **OpenSSH host filter:** a field above the alias list narrows it by alias, host or account.
- **File manager:** the listing leads with a drawing chosen by extension and, where it matters, by
  the whole name; directories get a solid folder. The header splits into a path row and an action
  row so a narrow panel keeps the whole path, and a parent row above the entries replaces the
  toolbar arrow. The list opens with name, size and modified; the other three columns sit behind
  the column chooser, and the tree, folded columns and sidebar fold are remembered.
- **Positions per half:** files and commands keep separate positions on each terminal tab. The
  position switch lives in the half it moves now, and the terminal strip only toggles the halves.
- **MCP client snippets:** the access tab offers fifteen clients, Qoder first and marked
  Recommended, each with the shape it actually reads — VS Code's `servers`, Codex's TOML,
  DeepSeek Harness's YAML patch, OpenCode's `mcp.local`, Cherry Studio's settings page.

#### Fixed

- **A recorded host key answers beside an older line:** a `known_hosts` file holding several
  records for one host no longer reports a changed key when one record matches the server exactly.
  The vault comparison looks at the algorithm too, so a record of another type reads as unseen
  rather than changed. The mismatch message names the presented fingerprint and the matching
  `ssh-keygen -R` command.
- **macOS update signature:** both macOS builds produced an update archive with the same name, so a
  merged release could pair one architecture's archive with the other's signature — the reason an
  Apple Silicon update from 0.3.0 to 0.4.0 always failed verification. Each macOS archive now
  carries its architecture in its name, matching its manifest entry.
- Trusting a host key from the connection-test notice no longer closes the session editor and
  drops its draft.

#### Notes

- The vault schema is 15. A 0.4.0 build refuses a vault written by 0.5.0; back it up before
  downgrading.
- `ProxyCommand` and `Match` are still refused before a socket opens.
- The browser edition is attached to the same release for amd64 and arm64.
- The installers are not code-signed and the macOS build is not notarized. Nothing in this project
  has had a security review.

### 中文

兼容与文件管理版本。终端可以按会话选择 UTF-8、GBK 或 GB18030，OpenSSH 的 `ProxyJump` 链会被逐跳验键地跟随；文件管理器围绕参考实现的紧凑列表重做：按类型绘制的图标、默认三列、会记住的树与列，以及放在每一半面板里的位置开关。

#### 新增

- **会话编码：** SSH 与 Telnet 会话可以各自选择 UTF-8、GBK 或 GB18030。输出用流式解码，拆在两次读取之间的字符会拼完整，而不是画成两个替换符；其他编码的输入在宿主侧转码。
- **按会话的退格：** SSH 会话可以选择发送 Ctrl+H 而不是 DEL。
- **ProxyJump：** 会话指定 OpenSSH 别名后，会按文件里的 `ProxyJump` 递归跟随——逗号分隔的多跳、`user@host:port`、带方括号的 IPv6、`none`——最外层跳板先连。每一跳都先探测、与已记录的键比对，然后才认证。保存的跳板仍然优先；跳板的 Host 块写了 `IdentityFile` 就用它。
- **OpenSSH 主机筛选：** 别名列表上方的筛选框按别名、主机或账号缩小范围。
- **文件管理器：** 列表按扩展名并视情况按完整文件名取图标，目录使用实心文件夹。头部拆成路径行和动作行，窄面板也能看到完整路径；条目上方的返回上级行取代了工具栏箭头。列表默认显示名称、大小、修改时间，另外三列收在列选择器里；目录树、折叠的列和侧栏折叠都会被记住。
- **两半面板各自定位：** 每个终端标签的文件和命令保持各自的位置。位置开关移入它所移动的那一半，终端条只负责切换两半。
- **MCP 客户端片段：** 接入页提供 15 个客户端，Qoder 排第一并标记推荐；每个客户端用它真正读取的形状——VS Code 的 `servers`、Codex 的 TOML、DeepSeek Harness 的 YAML 补丁、OpenCode 的 `mcp.local`、Cherry Studio 的设置页。

#### 修复

- **已记录的主机键可以与旧记录并存：** `known_hosts` 里同一主机有多条记录时，只要其中一条与服务器完全匹配，就不再报告键已变更。保险库的比对同时看算法，另一种类型的记录按“没见过”处理而不是“已变更”。不一致的提示会给出当前指纹和对应的 `ssh-keygen -R` 命令。
- **macOS 更新签名：** 两条 macOS 构建产出同名的更新归档，合并后的 release 可能把一种架构的归档配上另一种架构的签名——0.3.0 升 0.4.0 在 Apple Silicon 上校验失败就是这个原因。现在每个 macOS 归档在文件名里带上架构，与清单条目一致。
- 从连接测试提示里信任主机键，不再关闭会话编辑器、丢失草稿。

#### 说明

- 保险库 schema 为 15。0.4.0 的版本会拒绝 0.5.0 写出的保险库；降级前请先备份。
- `ProxyCommand` 与 `Match` 仍会在建立套接字前拒绝。
- 浏览器版随同一 release 提供 amd64 与 arm64 归档。
- 安装包未做代码签名，macOS 构建未公证。本项目尚未经过安全审计。

## [0.4.0] - 2026-11-19

### English

The connection and workspace release. A working OpenSSH setup can be reused as it is, the vault can
open with the system keychain, and the workspace gains connection tests, several terminals per host,
a file panel that can move to either side or stand alone, tabs in the title bar, and one chooser for
every new tab.

#### Added

- **OpenSSH configuration:** a session may name an alias from `~/.ssh/config`; its host, account,
  port and identity are resolved on every connection. The system `known_hosts` is read-only: a
  recorded key skips the trust question, and a changed one remains a hard stop.
- **Unlock with the system store:** on Windows and macOS the key derived from the vault password can
  be sealed in the system keychain. A password unlock or change refreshes it, and a failure falls
  back to the password form.
- **Portable self-update:** a portable copy downloads, verifies and replaces itself in place, keeping
  its `data` folder.
- **Connection tests:** SSH sessions can run the complete login without opening a shell, including
  jump hosts and the final host-key decision. Telnet and raw TCP test reachability. Results arrive as
  a transient notice.
- **Several terminals per host:** the tab's duplicate entry and the session menu can open another
  independent terminal for the same host.
- **File panel placement:** each terminal can put its files at the bottom, on either side, or in a
  standalone file-manager tab. The choice is remembered for new terminals; a standalone browser is
  shared by the session and closes only when the last terminal leaves it.
- **Tabs in the title bar:** a fifth tab placement draws the tab strip inside the window's title bar,
  with a shared strip and one scrolling row.
- **New-tab chooser:** the plus opens a searchable session tree for a new tab. Groups fold locally,
  matches always stay visible, and selecting a session that is already open uses the existing
  "open in a new tab / go to it" question.
- **Appearance:** terminal text can carry its own colour per theme, and the wallpaper can show
  through the workspace panels.

#### Fixed

- A vault document written by a newer build now names the newer document instead of reporting a
  wrong password.
- Choosing a background display mode now applies the chosen mode.
- The clear button is available on every list filter.

#### Notes

- The vault schema is 14. A 0.3.0 build refuses a vault written by 0.4.0; back it up before
  downgrading.
- OpenSSH directives this build cannot honour (`ProxyJump`, `ProxyCommand`, `Match`) refuse before a
  socket opens instead of taking a different route.
- A portable copy from 0.3.0 or older must be replaced by hand once; later portable copies update
  themselves.
- The installers are not code-signed and the macOS build is not notarized. Nothing in this project
  has had a security review.

### 中文

连接与工作区版本。已有的 OpenSSH 配置可以直接复用，保险库可以通过系统钥匙串打开；工作区新增连接测试、同一设备的多个终端、可停靠到侧边或独立成页签的文件面板、标题栏标签，以及统一的新建标签页选择器。

#### 新增

- **复用 OpenSSH 配置：** 会话可以直接指定 `~/.ssh/config` 里的别名，主机、账号、端口和身份在每次连接时解析。系统 `known_hosts` 只读生效：已记录的键不再询问，变更的键仍然是硬停。
- **系统钥匙串解锁：** Windows 和 macOS 上，由保险库口令派生的密钥可以封存在系统钥匙串中；口令解锁或修改会刷新它，失败时回退到口令输入。
- **便携版自更新：** 便携副本可以下载、校验并原地替换自己，`data` 目录保持不变。
- **连接测试：** SSH 会话可以在不打开 Shell 的情况下跑完整登录，包含跳板主机和最终主机键确认；Telnet 和原始 TCP 测试可达性。结果用会消失的提示显示。
- **单设备多终端：** 标签页右键的复制入口和会话菜单都可以为同一台主机再开一个独立终端。
- **文件面板位置：** 每个终端可以把文件放在底部、左侧、右侧，或独立的文件管理器页签。位置会记为新终端的默认值；独立浏览器由会话共享，最后一个使用它的终端离开时才收起。
- **标签栏并入标题栏：** 新增第五种标签位置，把标签条画进窗口标题栏，共用同一套标签组件并且只占一行、横向滚动。
- **新建标签页选择器：** 加号打开可搜索的会话树。分组只在本次打开内折叠，搜索结果始终可见；选择已打开的会话时沿用现有的“新标签页打开 / 切到已有标签”询问。
- **外观：** 终端文字可以按主题单独设置颜色，背景壁纸可以透到工作区面板上。

#### 修复

- 更高版本写出的保险库文档现在会明确指出文档版本更新，而不是报告密码错误。
- 选择背景图片的显示方式后会真正应用所选方式。
- 所有列表筛选都提供清除按钮。

#### 说明

- 保险库 schema 为 14。0.3.0 的版本会拒绝 0.4.0 写出的保险库；降级前请先备份。
- 本版本无法支持的 OpenSSH 指令（`ProxyJump`、`ProxyCommand`、`Match`）会在建立套接字前拒绝，而不是悄悄换一条路线。
- 0.3.0 及更早的便携副本需要手动替换一次；之后的便携副本可以自更新。
- 安装包未做代码签名，macOS 构建未公证。本项目尚未经过安全审计。

## [0.3.0] - 2026-11-18

The virtual-machine release. VMware Workstation machines on this computer are part of the library
now: imported with their UUID as identity, shown with their real power state, and driven from the
same workspace and the same agent tools as everything else. The session list also learned to
interleave groups and sessions, and a directory with thousands of entries can be narrowed by name.

### Added

#### Virtual machines

- Scan the Workstation inventory and import machines as sessions, into a chosen group or a new one.
  A machine keeps its UUID when its `.vmx` is renamed or moved.
- Running, suspended and stopped are drawn apart, so a suspended machine resumes instead of
  booting. The workspace starts, resumes, stops and suspends; the power tool adds reset, pause and
  unpause. A lock left by a machine that is not running can be taken over after confirmation.
- SSH, or RDP on Windows, opens from the machine entry. The guest account and password are the
  session's own vault slot.
- Snapshots can be listed, taken, gone back to and deleted; one can be cloned, linked or full, into
  a folder chosen through a host token. `.vmtx` templates are created and deployed the same way.
- Through VMware Tools: list and check paths, copy files both ways, run programs and scripts,
  create, rename and remove, list processes, read the environment, kill a process, and install or
  upgrade Tools.
- Configuration covers CPU, memory and cores, disks to create or extend, network and serial
  adapters, SATA and NVMe controllers, shared folders, VProbes (enable, load, reset), configuration
  entries, device connection and runtime variables.
- On the host: virtual networks and port forwards, console screenshots, key sequences that need no
  guest account, and the Workstation REST service for machine reads, MAC-to-IP maps and network
  creation.
- Host locations are opaque tokens whose paths stay in the vault; imported machines are reached by
  session id. The vault schema is now 13.

#### Agent tools

- 17 built-in VMware tools cover inventory, status and power, snapshots and clones, guest reads and
  writes, console keys, configuration, host networking, templates and images, screenshots and the
  REST reads. Destructive calls stop for the same approval and are written to the same audit log as
  every other tool.

#### Files

- The open directory can be filtered by name: `Ctrl+F` or the search button turns the address bar
  into a field, matching files and folders without case; Enter hands the keyboard to the results,
  Escape puts the whole directory back, and walking into another directory drops the filter.

#### Sessions

- Groups and sessions now share one order. A dragged row lands beside the row it was released on, a
  group can sit between two sessions, pinned groups keep their band, and existing vaults are
  numbered the way they were already drawn.

### Fixed

- Workstation 26H1 installs under 64-bit `Program Files`; that folder is asked before the legacy
  one, a registry entry only counts when the binary is really there, and a missing module command
  names `VMCLI_PATH`.
- Guest operations read the password from the session's vault slot rather than the global one, which
  made an unlocked vault answer `VAULT-LOCKED`.
- Snapshot revert and delete resolve the uid the query prints (`-d` for children), a clone creates
  its destination folder, and reset is hard so it works before Tools answers.
- Console capture uses `vmcli MKS`, which works before a guest has Tools or an account.
- The Workstation REST service no longer returns `.vmx` paths in its answers.

### Notes

- The vault is at schema 13. A 0.2.0 build refuses a vault written by 0.3.0; downgrading means
  restoring a backup.
- The installers are not code-signed and the macOS build is not notarized. Windows SmartScreen and
  macOS Gatekeeper will warn; check the SHA-256 in the release notes.
- The browser edition is attached to the same release for amd64 and arm64 as `*-web.tar.gz`, built
  against the glibc 2.28 baseline. It is not part of the desktop installers.
- Signed update archives and `latest.json` are attached when the signing key is configured. The
  update channel changes only when the release is promoted.

## [0.2.0] - 2026-11-17

The browser-host release. The interface now runs in a normal browser from a loopback host, so
machines without the newer WebKit — older or locked-down Linux, including UOS and Kylin — can use
the application without a desktop shell. Terminals, files and tab handling were reworked around
how people actually use them: one shared command history, tabs that survive a dropped connection,
and a file panel whose header is a single compact strip.

### Added

#### Browser host

- A loopback-only host (`sevenshell-web`) that serves the built interface and answers the same
  command names over HTTP and a WebSocket. One transport layer, `ipc.ts`, selects the backend, so
  the interface is the same code in both hosts.
- The vault, sessions and groups, known hosts, keys, SSH terminals with host-key decisions, SFTP
  browsing and text editing, transfers, settings and application facts all work in the browser.
- The host monitor, batch execution, the command library, container and Kubernetes workspaces,
  sync, key management, SFTP upload and download, drag-and-drop upload, and container and pod file
  browsers are part of the browser surface as well.
- The assistant and external MCP servers are available in the browser: the same tool registry,
  approval prompts and audit log as the desktop, an MCP listener and stdio bridge, OAuth sign-in
  for external servers with token refresh and reconnect, resources, prompts and resource
  templates, per-session agent policy, bounded context, and the same run limits (turns, one tool
  per turn, result truncation).
- Terminal, assistant and MCP events are delivered in the desktop's envelope, so every listener
  behaves identically in both hosts.
- Downloads started in the browser appear in the transfer panel with progress, and Stop cancels
  them. ZMODEM sends and receives through the browser's own file doors.

#### Files

- The address bar is one row: breadcrumbs navigate, and the empty part of the bar or `Ctrl+L`
  turns it into a field for typing a path. Enter or Go travels; Escape or leaving the field returns
  to the breadcrumbs without navigating.
- The panel header is a compact icon strip: refresh the directory, go up, new file, new folder,
  download (only once something is selected), upload, and upload from the clipboard.
- Directory bookmarks: named remote directories kept in the settings file and reachable in one
  click from the path bar's menu.
- The panel follows a `cd` typed at the keyboard, accepted from completion, sent from the command
  bar, or sent from the command library.
- A file browser opens a connection of its own when the terminal's connection has no room for
  another channel, instead of failing when the server reaches its per-connection limit.
- Opening a binary or oversized file as text reports the editor's answer rather than a failed
  transfer.

#### Terminals and tabs

- The tab menu offers duplicating a tab, reconnecting it, reconnecting every closed terminal,
  disconnecting while keeping the tab, closing it, closing the others, closing left, closing right
  and closing all.
- Reconnecting revives the tab in place: the same id, position and title, the same scrollback, and
  the new session writes below what the old one left on screen.
- Command history is shared by every terminal window. Lines run at a prompt are recorded — except
  at password, one-time-code and confirmation prompts — deduplicated, persisted, and offered back
  from the command bar. The history list closes when a click lands anywhere else.
- The host monitor mounts only where a sample can ride an SSH connection, and comes back by itself
  when a monitorable session is on screen again. Switching it off still means switched off.
- An SSH channel failure names the channel rather than a session, which is what made a full
  connection read as an unopenable terminal.

#### Containers and clusters

- A container page keeps only the namespace picker a runtime supports, and a cluster page keeps
  its endpoint and connection state. The session's name and kind live in the tab, not in a second
  heading inside the page.

### Fixed

- Browser-host events reached listeners without the desktop envelope, which left terminals blank
  and assistant deltas undefined.
- An external MCP server reconnects after its OAuth token is refreshed.
- A disconnected terminal tab keeps its last screen and its state; it no longer shows the
  open-failure card underneath, and reconnecting no longer replaces the tab with a new one.

### Notes

- The installers are still not code-signed and the macOS build is not notarized; Windows
  SmartScreen and macOS Gatekeeper will warn. Check the SHA-256 in the release notes.
- The browser host is a separate binary (`sevenshell-web`) and is not part of the desktop
  installers; it is built and packaged on its own. The Windows, macOS and Linux desktop
  installers are unchanged in shape.
- Signed update archives and `latest.json` are attached when the release signing key is
  configured. This is the first release that can seed the update channel once it is promoted.

## [0.1.0] - 2026-11-13

The first public release: a desktop SSH and operations client for Windows, macOS and Linux.
Sessions, terminals, files, containers, clusters and host readings share one application, and
everything the application knows stays on this machine.

### Added

#### Sessions and terminals

- Saved sessions in an encrypted vault, with groups, search, import/export and one passphrase.
  Argon2id derives the key and XChaCha20-Poly1305 encrypts the contents; the passphrase is never
  stored.
- SSH with a password, private key, keyboard-interactive answers or the system key agent. Jump
  hosts, local port forwarding (`-L`) and a SOCKS5 proxy (`-D`) are part of the saved session.
- Telnet, raw TCP, serial, local shells (PowerShell, Command Prompt, Git Bash and the Unix login
  shell) and WSL on Windows.
- Tabs, search, links, keep-alive, reconnect, asciicast v2 recording, 190 colour schemes,
  typography, cursor settings and keyword highlighting seeded with 22 rules.
- Host keys are verified before authentication. An unknown key is a decision; a changed key stops
  the connection.

#### Files

- A two-pane SFTP workbench: create, rename, delete, edit text in place, upload and download.
- A transfer queue with pause, resume and retry from where a transfer stopped. Transfers outlive
  the tab that started them, and a directory can travel as one archive over SSH.
- WebDAV and FTP/FTPS folders in the same workbench, SCP fallback when a server has no SFTP
  subsystem, and ZMODEM inside the terminal with the system file dialogs.

#### Operations

- A host monitor for load, CPU, memory, swap, disks, processes, network and sockets, sampled over
  the connection that is already open. Nothing is installed on the server.
- Batch execution: one command on several hosts, a result per host and a risk verdict before it
  runs.
- A command library with `#1`–`#5` slots, history and completion.
- Sync sessions and commands to a WebDAV server, or to a snippet on GitHub, Gitee or GitLab.
- RDP on Windows through the system Remote Desktop client.

#### Containers and clusters

- Docker, Podman, nerdctl and WSLC: containers, images, logs, stats, an exec terminal, files and
  image-archive import, on this machine or through an SSH session.
- Kubernetes: kubeconfig contexts, resource lists and watches, pod logs, exec, pod files, metrics
  and YAML editing, directly or through an SSH session.

#### Assistant and MCP

- An in-app assistant for Anthropic, OpenAI-compatible endpoints and local models.
- An MCP server for external clients. The assistant and MCP clients use the same tool registry,
  risk rules, approval prompts and audit log; credentials stay in the vault.

#### Packages

- Windows x64 and ARM64: MSI, NSIS, portable ZIP and a WebView2-offline NSIS installer.
- macOS Apple silicon and Intel: DMG, plus an update archive when the release signing key is
  configured.
- Linux x64 and ARM64: AppImage, deb and rpm.
- `latest.json` covers all six platform keys when the release signing key is configured.

### Notes

- The installers are not code-signed and the macOS build is not notarized, so Windows SmartScreen
  and macOS Gatekeeper will warn. Check the SHA-256 in the release notes before running one.
- A portable Windows build keeps its vault, settings and MCP bridge in a `data` folder beside the
  executable.
