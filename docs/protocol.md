# 协议

自研协议的范围是**传输帧、游标与重连、去重与乐观消息、错误模型、确认令牌**；事件语义
不重造，直接采用上游 `@openagentpack/sdk` 的 `SessionEvent` 契约（见
[ADR-0001](./adr/0001-self-designed-protocol.md)）。

## 运行中消息

普通会话的 `text_steer_enabled` 默认关闭，可从输入框的 `+` 菜单按会话修改。已连接语音或已开始共享画面时强制开启引导，结束后恢复原有选择。展开协作面板、收到邀请或授权未完成时不启用。服务端对直接引导和等待项转引导执行相同的校验，未启用时返回 403。查询、编辑、撤回和正常排队不受开关影响。

运行中可追加文本时，Enter 和主按钮在开启引导时发送 `steer`，关闭时发送 `next_turn`。开启时仍可点「排队」单独发送一次 `next_turn`。空闲时沿用普通发送，切换设置不投递输入框草稿、不调整已排队消息。修改偏好按可写会话绑定。SSE 短断保留正在提交的请求，回执丢失时只回读详情，核对前禁用运行中的默认发送。若焦点刷新取代回读，须等同一会话最新一次回读成功，不能以旧详情判断 Enter 的投递方式。切换会话或失去写权限后丢弃旧回执。

员工会话发送时可传顶层 `delivery`。新任务用 `next_turn` 进入队尾，补充指令用 `steer` 注入活动轮，无活动轮时优先入队。引导不打断工具，受理不代表已执行。审批和停止操作仍独立。活动轮中的直接引导按续轮准入，空闲时按新轮检查额度并登记当月用量。排队不替换活动轮。

Web 的直接引导、等待项转引导和语音引导共同核对活动主轮。已受理但尚无运行证据时保留草稿和显式排队，不能直接引导。确认目标后传 `expected_turn_id`（本轮首个 running 的事件 ID）、`expected_turn_boundary`（前一个主轮终态事件 ID，首轮传 `null`）和 `expected_turn_input_id`（`providerTurn.inputEventId`，本轮主输入的回显事件 ID）。终态缺少 ID 时不能假定为首轮。SDK 无法确认主输入时保留草稿，允许显式排队。三个字段只供 Kit 核对，不交给 Provider。

服务端从请求入口记录实时连接上的轮次变化。体验会话观察到主轮结束后，按会话保存最近一次已结束主输入 ID 的 SHA-256 摘要，重连或进程重启后只用它排除旧目标，不据此认定当前轮。未观察到的终态、升级前缺失的摘要和崩溃前未写入的记录无法从相同的远端快照补推。无现成连接时，先绑定新连接再等就绪和历史回读。远端详情和历史核对后，用同一次数据库查询复查会话归属、目录权限、归档状态和开关，再核对临时协作状态与本地轮次。旧客户端省略轮次字段时仍检查服务端已观察到的变化。仅传起始 ID 且历史中存在复用或旧轮起点缺失时拒绝引导。若状态 ID 同时复用或原位覆盖导致分界不明，须核对主输入，不能凭一对相同的状态 ID 放行。`next_turn` 回显缺少 `ma_delivery` 时，结合 Inbox 排除仍在队列中的消息。历史只有等待审批或重新调度后的恢复状态时，不能把它认作旧轮的起点。即使前后均为 running，已跨轮或不能确认原轮时也返回 409 并回滚本次预留。等待审批与恢复执行属于同轮。最后一次同步轮次检查与调用写入网关之间不再等待异步操作。上游不支持带原轮条件的原子投递，网络在途仍可能切轮。

引导返回成功回执后，Kit 再核对本地连接、远端会话详情、历史分界和等待状态。观察到切轮、消息仍在等待、撤回或读取失败时，返回 `accepted=true` 和 `turn_unconfirmed=true`，保留直发事件 ID，成员幂等回读也保留该提示。客户端提示核对会话和等待队列，不自动补发、撤回或中断。云端输入回显可能晚于受理回执，未返回提示仅表示未观察到冲突，不能据此声称模型已执行。

活动轮中排队只预留 Turn，确认进入排队项的新轮后才切换准入月份。前轮 idle 不能结清仍为 pending 的排队项。撤回或同轮引导不改变活动轮的月份。排队跨月时，只有能核对前一轮终态的累计采样才能划分非零增量。缺少分界采样的维度在涉及的成员和模版月账中标为未知，日账仍按采集确认日计入实际增量。排队受理时保留前一主轮终态和受理前已观察到的主输入 ID。终态原位更新后，旧输入即使排在终态后也不能作为新轮起点。终态 ID 复用且缺少可靠采样时，不按 ID 最后出现的位置推算分月。仅已出队和原位置的 `completed` 快照不足以证明同轮投递。按已受理事件 ID 核对明确的投递标记、引导或撤回成功回执，不凭位置永久免除对账。已确认撤回或同轮注入且增量已结清的旧会话，详情暂不可读不会使当前用量失效。运行状态和用户回显缺少任一项时，即使已出现下一条终态也暂缓结算，阻止错误的限额放行和删除。跨月核对按终态位置识别未决区间，避免运行状态 ID 复用造成误判。若不限量会话此时受理普通新轮，仍独立登记 Turn 和受理月份，保留旧基线，证据完整后一次计入累计增量。共享模版准入预览包含其他成员尚待切月的排队会话。启用日限时，即使在受理月份之后才采集，也要把未入账增量计入采集日的预览，月账仍归受理月份。首个有效输入丢失投递标记时，可用本会话受理的 Inbox 事件 ID 和新一轮运行证据核对。用户消息仍在旧轮位置、后续独立运行又缺少输入时，暂缓分摊。计数短暂缺失时保留最后有效累计，恢复采集时补记增量。删除前趁历史仍可读取核对最终归属，已删除的旧会话只剩累计值时不猜测分摊。月账分摊未知本身不阻止仅启用日限额时使用独立核实的日账。有限额成员无法在活动轮排队时返回 409，`details.reason=inbox_turn_running`。客户端保留草稿，待本轮结束后再由用户发送，不自动重试。
[等待队列](https://docs.bailian.console.aliyun.com/zh/model-studio/session-inbox-api)只展示可操作的等待项。编辑按版本替换文本，附件从原项复制。按原事件 ID 引导、撤回，失败先回读，禁止自动重发。不为引导建立新的本机工具绑定。同轮引导不切断本机回执核对，新轮开始后清除上一轮的中断标记。未投递和已撤回的快照不切断主轮、工具配对、审批展示或本机待办。转为引导后可能保留原 next_turn 标记，展示与回执按实际主轮和请求身份核对。写入授权独立校验，不明归属的消息不能继承原授权。删除期间禁止调整引导偏好及更新队列，并等待已登记的写入结束。归档会话拒绝两种投递。

已受理的排队项等待自动切轮时，即使浏览器离开，服务端也会在前一轮结束后保留上游流最多 30 秒。后续 running 重新进入运行态跟踪。自动调度没有新的客户端发送时间，stream 模式用已投递的队列事件 ID 区分不同轮次的终态同步任务，避免重复使用上一轮的同步键。历史水合、实时帧和本连接期间成功的 Inbox 查询都能恢复等待项。迟到的查询不重新登记已投递或撤回的事件，也不把结果交给替换后的连接。以主轮终态后的首条有效输入锁定该轮身份，忽略旧快照重放。排队任务已经出队后重连，首个终态缺少排队事件 ID 时用终态事件的身份与创建时间区分同步任务，证据不全时使用当前连接的事件游标。新轮先回显用户消息时继续保留已受理证据。停止标志只对被中断轮生效，完整重放后仍能进入后续轮的审批或澄清。

## 桌面实时协作

`sessions.skydive` 的 open 返回临时 channel，exchange 只接受同一成员和会话的活动 channel。语音使用 16 kHz PCM16 输入，返回 24 kHz PCM16。同批 PCM 分块先合并再编码一次。共享期间约每 1.1 秒传一帧，未开麦时只传图像，由服务端在图像前补 100 毫秒静音，不执行该响应中的工具指令。开麦时建立独立的新通道，避免纯画面阶段迟到的事件触发工具。桌面动作由独立视觉循环按需获取画面。close、成员替换连接、超时及服务关停均释放原连接。MA 的消息流继续使用原 SessionEvent 合同。
仅共享画面时，Kit 依据桌面主窗口上报的共享状态为成员与会话临时开启引导。桌面客户端发送 `share_open` 时指定 `defer_activation=true`，拿到通道后立即用 `share_renew` 确认，确认前不授予临时引导。旧客户端省略该选项时仍在登记时生效。仅看屏的实时连接指定 `screen_only=true`，不接受音频且不能单独开启引导。语音连接以 `open` 携带 `defer_activation=true`，获得通道后先发不含媒体的 `exchange`，确认成功才启用语音引导。旧客户端省略时沿用握手后启用的规则。共享确认后每 10 秒续期，结束后发送 `share_close`。共享标识独立于语音通道，30 秒未续期即失效。旧标识不能关闭后续共享。同一成员的共享与语音分别按请求到达顺序开通，查权后丢弃过期或被取消的请求。服务端无法直接读取操作系统选窗状态，此登记不传窗口名或画面，也不授予电脑操作权限。暂停桌面操作和收起面板不结束现有共享。共享登记或续期失败时保留显式排队和手动重试，不把尚未确认的引导自动改为排队。

Mac 委派工具沿用已有本机扩展与调用身份。回执中的任务标识只用于同一协作中的状态查询、取消，不能作为授权凭证。桌面暂停、关闭语音、引导云端、停止云端分别处理。接管时主进程按推理 ID 通知 Web 取消请求，服务端将请求终止信号传给视觉模型调用。迟到结果不能触发旧操作。浮栏仅接受当前已载入页面的链接，按绘制时的任务和接管代次核对操作。语音 exchange 可携带通道内正整数 `context_id`。桌面任务、选窗、接管和云端主轮变化各自更新控制上下文。录音处理器以每个音频块的首个采样点记录代次，主线程延迟消费时沿用该值。跨代次音频分包，服务端用语音起点的 PCM 偏移和响应身份关联工具事件，回传 `context_id`。模型不接收该字段。无法核对来源或对应任务已变化时，拒绝控制指令并要求重述，状态查询仍可用。工具回填触发的续答不构成新的口头指令。连续起音或续答重叠时无法可靠区分归属的响应不能触发控制。语音分片按响应 ID 核对，完成事件缺少 ID 或与先前分片不一致时不执行控制。语音起始事件按事件和语音项 ID 去重。连续三个响应仍有未配对的起音时，服务端关闭旧通道并返回 409，`details.reason=voice_reconnect_required`，用户手动重开语音，旧指令不重放。客户端积压 20 个音频块后若仍有新块到达，停止语音并提示用户手动重开，已授权的独立看屏可继续。当前共享的画面重新发送成功后清除传输中断提示。失效通道不能通过迟到响应恢复，面板收起时也显示重开提示。读屏转写中的工具标记只做异常提示，不解析或执行。等待澄清（`needs_input`）保留原任务记忆，必须确认回答后继续。`blocked` 为终态。委派任务结束后仅在本次连接和所选目标内保留最近 16 个回执摘要，最多 10 分钟。取消只适用于当前尚未结束的委派任务。断开委派、更换目标或结束协作即清空回执。

## 后台设备任务

### 独立宿主的设备委派

[SDK 委派函数](interfaces.md#独立宿主的本机-agent-委派)用于独立执行 Agent，员工页本机绑定不自动接入。
宿主冻结本轮候选和权限。仅在最近用户消息与发送回执一致、原线程相符、仅有一个未回答的有效
`run_local_agent` 请求且当前唯一待办与它匹配时，才接受委派提议。已中断、事件错误、重复、轮次不符、
未知目标或超出候选写权限时，不能据此启动作业。

Kit 设备服务负责配对、审批、启动许可、取消和恢复。模型提供的 `path` 和 `write` 仅表达意图。
未注入路由策略时，首次派单必须能确定唯一设备，采用配对默认执行器或可信渠道明确指定的已授权执行器。
续接仅允许同会话已回填作业的原目标。宿主可通过 `@openagentkit/device-sdk` 0.5.0 的
`/routing` 合同处理设备别名、排除条件和执行器专属触发词。策略的 `targets` 限于本轮已授权候选，
`allowed` 只可进一步缩小允许执行的集合。Kit 仍从原配对记录核验目标和权限。

成员使用 `/client` 发起委派，`/worker` 使用设备配对令牌领取作业。执行器 ID 遵守
`^[a-z][a-z0-9_-]{0,63}$`。真正可用范围取设备配对授权和宿主显式注册驱动的交集。
只读 Worker 核实原设备、项目、执行器和租约后，对写入或无效目标在 ACK 前分别回报
`read_only` 或 `invalid_target`。身份不匹配时不发送确认或拒绝。开工许可不明时不重新执行。

续接要求原作业已成功回填且属于同一成员、会话、设备、项目和执行器。服务端在发送前固定原引用，恢复不重新选择。设备声明 `supportsResume` 后才可领续接单。原生 ID 仅由宿主设备核对。每轮更改文件时仍须批准当前任务，Worker 默认禁写。只有配对允许、目标为已有普通文件且受信本机 `allowWrite` 复核通过才进入批准后的执行。
空领取在同一进程按设备定向唤醒。其他连接变化由定时补查和截止检查覆盖。HTTP 客户端断开释放等待，已领取的任务仍按原租约处理。
**设备应用交换**。可选 `DeviceApplication.deviceChannel` 必须同时实现 `accepts` 和 `exchange`。
服务端使用握手令牌查询原设备及有效成员，在处理前与返回前核对当前授权。应用负责按账号、范围和动作进一步收紧。
设备端须显式注入 `WorkerApplication`，只有连续运行才启动。通道不能替代普通任务领取、启动许可、结果审批或成员会话。
传输失败由应用按操作标识对账，SDK 不自动重复应用动作。

同一轮只保留一个派单来源。
原生委派按同一会话、轮次、线程和 `call_id` 核对终态，输出字符串编码 `{round,call,result:{status,text}}`。
长任务进度和执行器会话标识留在宿主。结果未知先核对原调用及作业账本，不重复派单或盲目回填。

开工前，原调用之后的状态历史若与待办冲突，Kit 不签发许可。MA 接受回填时可能先出现 `running`，
再出现 `function_call_output`。只有在历史回查已核实原调用、线程、状态和输出摘要时，
才容许回执前紧邻的这条状态过渡。对尚无作业的轮次，取消也会持久化，阻止历史迟到后再入队。
回填暂时无法核实时，同一租约、同一内容的请求返回 `settled:false`。永久冲突保留在端侧待核对。
固定版本补查暂不可用时保留原轮，等待下一次核对。已进入待核对的开工请求即使收到新租约也不能自动重跑，
设备只在确认相同作业、相同内容且租约已更新时明确拒单，避免阻塞下一笔。

### 已授权渠道的接收与送达

[服务端宿主](interfaces.md#设备宿主与策略)通过 `createDeviceHost(app, { owner, workspace })` 固定成员和空间。
Kit 复核成员与 MA 会话，提供提交、恢复、预览及取消能力。[接力侧](device-workers.md#渠道接入)
另行固定租户与本人账号，通过适配器回查原会话和原消息。接力使用 `@openagentkit/device-sdk/channel` 的
`DeviceChannelPolicy` 判断联系人、群提及、转发、触发词和追问可见性。渠道身份不明、共享或机器人身份不能获得私人设备授权。
非本人请求须由本人接手。以下渠道状态与送达账本归接力宿主。
引用续接须匹配同一发送者、渠道会话、Kit 会话和已送达的前序记录。策略只能剥离入口标记，不能新增指令。

- Kit 在调用 MA 前明确拒绝派单时，通过 `onRejectedBeforeSend` 告知接力，接力将该消息置为 `cancelled`，
  保留去重和顺序记录，释放当前会话。本地额度检查等准入失败可以撤销本次尚未发出的意图。
  进入 Provider 后的同名错误不能作为未发送证明。
  已进入发送流程或历史记录无法证明未发送时，`dispatching` 仅按原 `clientMessageId`、受理身份、
  用户事件、摘要和轮次核对，不重发。渠道已经提取过前缀的正文不得再解析触发词。
- 作业 `delivered` 仅表示 MA 原调用回填已核实。渠道答复须单独预览。策略判为 `private` 时不可外发，
  否则仍须本人明确批准当前正文摘要。发送前持久化唯一意图，只能向原会话引用原消息回复。
- 渠道 `posting` 状态只回查原意图，核对本人账号、会话、引用、顺序和正文摘要后，才标记渠道
  `delivered` 并记录 `receivedId`。回执无法核实时保持待核对，禁止自动重发或由其他渠道重复回复。
- 渠道先持久化 `cancelling`，等待原轮取消确认。结果未知时禁止审批、续接或外发。
  完成先于取消时恢复到待预览状态，须重新核对答复。

## 本机 Function 调用

员工页在首条消息前完成授权。服务端核对[发布声明](local-tools.md#发布与升级)、会话来源规则和绑定版本后返回 `mode="preset"`。断开连接立即撤销授权，保留已发布的声明。

员工页对新连接一次授权 `read/list/glob/grep/write/edit/shell`，另加用户勾选的 MCP 和 Skill。选择目录与发现工具不建立执行授权。
已有绑定沿用原工具范围。扩展换源后需重新勾选该来源，重连或换源不继承自动执行。宿主仍按实际传入的 `ids` 绑定。
SDK 在页面内维护 `ask`（默认）、`turn` 和 `session`。宿主绑定时传 `automatic: false`，逐笔核验后才传递批准。
本轮授权在整轮结束时收回，工具等待和恢复运行不算新轮。保存工具设置后回到每次确认。

入口缺失、重名或参数结构不匹配时，服务端返回 `mode="unsupported"` 和空待办。普通聊天与云端审批继续可用。
本机授权只影响当前连接，不改写会话或 Agent 的工具配置。文件和终端工具只接受直接调用，MCP 与 Skill 只接受清单内的包装调用。

- SSE 和轮询只触发核验。服务端读取当前 Session 和分页历史，对照最后一轮的 `function_call`、最新 `idle / requires_action`、`pending_function_call_ids` 和已出现的输出。已中断、歧义、待办变化或已处理的调用均不能派发。
- 发送前，SDK 的 `beforeSend(sessionId, writeTarget?)` 记录当前绑定和可选的本轮写入限制，返回本次发送的回执处理函数。页面通过 `onAcknowledged` 传入同一会话受理的 `event_ids`，无回执时传空数组。回执到达前等待。只有唯一非空 ID 与待办的 `turn_event_id` 相符，才可处理该轮本机请求。不得按文本、乐观消息或 SSE 到达顺序推断归属。
- 若发送时尚未绑定，用户可在同页首次等待授权时主动启用。SDK 复核发送回执与轮次一致，且待办包含 `kit_local_catalog`、不含独立直调请求，才将本轮关联到首次绑定。已经绑定的轮次不得换绑续跑。绑定变化或轮次无法核实，暂停该轮本机请求，读取和自动执行也不例外。用户核对结果、停止本轮后再发新任务。仅 SSE 重连不改变仍有效的宿主绑定。
- `kit_local_catalog` 返回 `{tools}`。对每个 `kit_local_call`，服务端从历史关联该请求出现前同线程最近成功回填的清单。SDK 核对 `catalogs` 中唯一对应的清单身份确由当前绑定提交。同绑定同线程可沿用有效清单。轮次和绑定一致但清单无法核实时，只回填错误，要求重新获取清单、发起新请求。后到的清单不能追认已有调用。
- `kit_local_call` 使用 `{name,arguments}`，名称必须属于本次授权。确认前重新读取并核对线程、请求事件、调用 ID、名称和参数。拒绝时只回填错误结果。云端 `tool_approval_request` 单独处理。
- [本机运行时](../packages/local-tools/README.md#nodejs-运行时)每次成功 `bind` 都返回新的随机 `bindingId`。`execute` 顶层必须携带原绑定标识，宿主先核对标识，再校验会话、工具及确认权限并检查去重记录。标识仅存于本机内存，不上传、不入账。刷新工具目录、重新绑定或断开清除内存回执。磁盘去重键仍按服务来源、会话、线程、请求事件和调用 ID 计算。
- 客户端提交原始身份和 `output`、`is_error`。服务端复核并沿用原 `session_thread_id` 发送 `role=tool` 的 `function_call_output`，数据段为 `{call_id,output}`。202 仅表示受理，最终状态从 Provider 事件读取。回填失败时，只有同一绑定仍持有原结果且核实原请求未变，才能手动重交该结果。空待办不能单独证明已送达。不得重放未知状态的写入。本机凭据、启动配置和审批选择不随消息发送。
- 刷新或退出后不恢复本机授权。重连时重新核验当前待办，不能根据聊天卡片自动执行。若历史晚于 `requires_action`，未连接时只短暂补查，已连接时继续低频检查。远端结束本轮后清除等待提示和旧审批卡，丢弃仍在途的旧待办查询。下一轮的本机操作按新的请求独立审批。
- 终端、MCP 和脚本不受工作区文件边界限制。取消中断进行中的工作，已经发生的副作用需要用户核对。
- 停止时并发取消本机执行和中断远端回合。另一页面先停止时，执行页从实时事件或分页回放按调用的请求事件 ID 认领中断，即使回放已进入下一轮，也只取消旧调用和丢弃其迟到结果。主会话的 `idle / end_turn` 只有在同一轮观察到整轮 `interrupt` 时才显示为中断。定向 `session_thread_id` 只停止目标子线程，主会话的待办、回填和终态独立核验。中断失败时关闭自动执行，只读核对原待办，仍有效的审批可以继续。执行结果未知时断开授权，禁止自动重跑。预置模式未授权时，停止成功后清除该轮的连接提示，后续普通消息不要求连接本机。
- 对定向中断，Kit 保留百炼仍标为待处理的主线程 Function。如果百炼已经为主调用生成中断回执并从待办移除，Kit 撤销对应审批并允许下一轮正常调用；已经关闭的 `call_id` 不再回填。

页内本机工具只处理有效用户事件之后、来自助手且状态完整、只有一个 data 块的请求。
事件、元数据或数据块带错误标志时不派发。清单请求、清单回执与具体调用必须对应同一线程，
仅缺省与 `thrd_main` 等价，不折叠其他动态主线程 ID。SDK、宿主执行账本和服务端用量账本按这一规则比较身份，兼读旧缺省键，发给 Provider 时保留原始字段。
请求、清单、澄清与回执的调用 ID 或线程字段冲突时不得据此派发或批准。澄清只有同线程、已完成且无错误的完整回答才解除等待。

### 工具记录的来源展示

SDK 用原始请求事件派生展示字段。受管本机 `function_call` 标作 `toolSource: "local"`，`tool_call` 和 `mcp_call` 标作 `"cloud"`。澄清与其他自定义函数不猜测位置。回执不改写原调用名与目标。展示标签不授予权限，不代表调用已成功。
扩展名称仅从调用之前、同线程已完成的清单回执中匹配，宿主固定格式之外的说明不作名称。旧记录缺失清单时保留通用动词。可选的 `waitingReason` 区分本页可继续的清单、独立工具请求和原绑定不可核验的请求。展示状态不改变发送、执行及审批合同。

工具分片的可选 `toolRequest` 记录原始调用种类、规范化线程及可用的请求事件 ID，供展示匹配使用。
本机 `executingRequestId` 仅在派发给宿主执行期间标记对应的请求，拒绝、等待授权或回填不视为正在操作文件。
聊天 SDK 在当前用户轮内用审批批次和调用 ID 关联决定，再按工具类型、原始线程、名称与调用 ID
将 `approvalStatus` 投影到仍在等待工具结果的云端步骤。动态主线程使用审批事件的原始线程，
不改写子线程路由字段。审批卡从待办移除后，明确的拒绝回执仍用于展示，直到收到工具结果或回合结束。
这些字段只用于客户端展示，不进入审批或回填请求，不改变执行权限。
工具步骤按当前用户轮、原始线程、工具类型和调用 ID 归并。不同动态主线程即使共享时间线，也不能互相覆盖。
进行中回执不提前标成功，失败和中断按错误展示。

### 固定工具直调

1. `kitLocalFunctions()` 返回七项基础工具和两个扩展入口，发布时另加 `kit_ask_user`。新建会话读取目标 Agent 的实际版本。完整声明匹配时锁定该版本，用 `agent_with_overrides` 仅补充 system，保留原文且不重复追加。禁止用会话 tools 整组替换原工具。已有会话不修改。
2. 服务端核对会话和发布版本的十项声明，包括名称、说明和参数结构，拒绝缺项、重名、版本漂移或缺失来源规则。云端写保护另按[能力核验](#能力核验)检查。协议没有实验开关。
3. 七个基础函数直接使用 `function_call.arguments`。服务端只接受与本轮主用户消息同线程的直调，缺省与 `thrd_main` 等价。SDK 核对发送回执、原绑定、唯一声明、参数、权限与审批。未获授权或换绑时不执行，也不能经包装入口重试。
4. 扩展清单只含本轮授权的 MCP、Skill，受保护的文件轮返回空清单。服务端拒绝包含基础工具的成功清单，以及用包装入口转发基础工具的成功回填。拒绝和执行失败仍按原请求事件、调用与线程回填。

## 本轮写入保护

发送时手选或自动判断出[写入位置](interfaces.md#写入位置)后启用。每轮限制一个目标文件，跨线程生效，不修改会话工具或提升权限。
普通发送保留原有工具策略。旧 Agent 的 `always_allow` 云写不经过 Kit 审批，无法通过提示词或客户端拦截保障位置。

### 自动判断

新会话在既有来源规则后追加工具指引，保留已发布的工具名和参数。已有会话沿用原来源规则，仍须核对完整声明和固定版本。
MA 负责理解用户的复杂表述。Kit 只对明确限制和可判断的单文件目标加约束，不要求模型额外返回一段计划或重复生成用户消息。
本机写入提议取自 `kit_local_write`、`kit_local_edit` 的 `path`，云端取自内置写入审批的 `file_path`。工具参数不能扩大本轮范围。

体验页在启用本机工具后对未手选的输入使用 SDK 共享规则。优先识别保存动作的明确目的地。对本轮明确本机项目的单文件保存请求，
「这里」可沿用该项目，输入目录不自动成为输出目录。仅有文件名、多个候选、路径不安全或同目录所指不清时，请用户明确目标。
标题和正文提到的位置不单独决定写入端。包含空格的文件名用引号标明全名，不能截取后半段作为目标。
查询修改记录不产生写入指令，翻译或汇总之后的明确保存动作仍受约束。“用 A 更新 B”和“复制 A 到 B”均写 B。
引用和润色、命令或其他工具不作为文件写入授权。是否已挂载附件、哪一端最近被读取均不能单独确定写入端。

提交时冻结实际文本对应的目标，首次建会话、原始绑定、发送和回显须一致。手选优先。自动结果带
`source: "inferred"`，服务端在转换技能标记前复算。可见首行记录自动来源，参与消息摘要与幂等核验。
推断为 `confirm` 时先澄清，不发送含该标记的任务。自动本机写入必须已有本机绑定与文件写入能力。
旧宿主不支持、断连、回执或目标不符均不允许将同一受保护请求降级重发。应先升级服务端，再升级宿主及页面。

### 能力核验

- [独立 Agent](local-tools.md#为写入保护准备独立-agent) 必须具备本版本的完整本机入口和 `kit_ask_user`，其余只允许一个默认关闭、逐项启用的云端内置工具组。云端读取限 `read`、`glob`、`grep` 且有效策略为 `always_allow`，云端写入限 `write`、`edit` 且为 `always_ask`。无云端写工具为 `read_only`，存在审批写工具为 `approval`。云端工具组为空、策略不明、云端命令、额外 Function、云端 MCP、Skill 或多智能体等执行途径均不纳入保护。
- 新建受限 Agent 后按实际版本回读，逐项核对计划和生效权限。无法核实时保留创建回执，标记发布失败，禁止自动重发。发送时以当前会话工具和版本为准，必要时读取固定版本补证。版本声明不能覆盖会话中已放宽的权限。
- Kit Client 与 Server 分别在发送前检查会话能力。只有 `approval` 可选择云写。服务端把可见限制放在用户消息首行，参与消息幂等核验。仅本机写入时，提示使用 `kit_local_write` 或 `kit_local_edit`。恢复时从主会话最近一轮用户消息读取限制，模型输出、子线程消息、澄清选项和工具参数均不能扩大授权。跳过、部分回答和未核实的澄清不能作为写入依据。

### 写入前复核

- SDK 要求本页发送时记录的目标与当前待办一致。受保护轮只派发已授权的固定文件工具。云端或只读目标只允许本机读取。手选仅本机且指定路径时首笔可沿用自动执行，后续实际变更须重新批准。自动判断、未指定路径或位置待确认时逐次批准。SDK 和宿主分别固定本轮相对路径，拒绝、请求变化或结果未知后不得改写其他文件。
- 受保护轮在同一绑定中跨线程识别重复的 `kit_local_write`。同一轮、同一路径、正文与最近一次成功保存完全相同且没有中间编辑时，SDK 以新调用身份回报前次已保存、本次未执行，宿主按摘要兜底。该结果不证明当前文件仍未变化，不借用旧批准、不额外读取文件。遇到拒绝、执行未知、待核实回执时不得按新请求自动重试。原调用账本不变，编辑、读取与新轮次不按相同正文去重。
- 若本轮已有云端非读取审批请求，或澄清尚未完成就出现本机非读取请求，服务端标记本机 `write_blocked`。SDK 本轮停止派发写操作，仍可读取。已执行的调用只按原回执核对。
- 云端非读取审批只有在目标为云端或待确认、无本机非读取请求、澄清已完整核实，且本轮仅有一个可辨认的内置 `write` 或 `edit` 审批请求时才可批准。`file_path` 必须有效，若同时提供 `path` 或已预选文件则逐字一致。冲突时仍可拒绝或停止。发送允许决定前再次核对原批次、请求、线程、参数、目标和权限。
- 受保护的云写审批还需用发送回执核对主用户事件 ID、完整文本摘要和最新限制。实时缓存和分页历史中的澄清、本机调用、中断与审批请求须一致，所有 Function 按线程和调用 ID 完整配对。澄清回填逐题核对原题、选项和回答状态。验证失败时保留拒绝入口。
- 已指定云端文件且审批所在的线程已有成功的本机文件读取回执时，后续辅助查询（`kit_local_list`、`kit_local_glob`、`kit_local_grep`）返回明确失败仍可逐次人工审核。缺回执、读取失败、取消、中断、调用未完成或跨线程均不适用。仅缺省主线程与 `thrd_main` 等价，动态主线程按原始 ID 核对。
- 本地成员复用用量账本的主消息受理记录。匿名和外部身份仅在原服务进程保留受保护轮的回执与摘要，跨进程或重启后无法补证，带保护标记的请求不能批准。若同时缺失进程内回执和上游保护标记，现有合同无法识别原限制。需要跨进程恢复时使用成员身份并保留上游原始用户事件。
- 拒绝并准备本机草稿时，必须核实同会话、同轮、原线程与批次和调用的 `deny` 回执以及后续主会话 `idle / end_turn`。切换会话或轮次、中断、超时、结果不明均不生成草稿。保留已有输入和附件，禁止自动发送、转写正文或重放原请求。

## 澄清 Function

Kit 在新建 Agent 的确认发布流程中添加 `kit_ask_user`，并回读发布版本核对声明。既有 Agent 继续使用原配置。会话沿用该发布版本的工具声明。

1. MA 需要用户补充关键信息时调用 `kit_ask_user`。`function_call.arguments` 包含 `questions`，每组 1–6 题，每题包含稳定的 `id`、`prompt` 和 `type`。`text` 是问答题，`single` 和 `multiple` 为选择题，提供 2–8 个带唯一 `id` 和 `label` 的 `options`。选择题可逐题设 `allowOther`。
2. 前端从现有聊天流检测澄清调用，再向 Kit 查询当前待办。服务端核对会话归属、Function 声明、最新 `requires_action`、待处理调用 ID、分页历史和中断边界。问答和选项按纯文本展示，解析失败时保留整组跳过入口。
3. 用户可交答齐的问卷，或确认跳过未回答的题目后部分提交。用户还可增加组级 `note`，或直接跳过整组。Kit 按原调用校验题目 ID、选项 ID、单选约束和自填权限，将答案归一化为带组级和题级 `status` 的 JSON。
4. Kit 按原 `call_id` 和 Provider 记录的线程回填 `role=tool` 的 `function_call_output`，沿用同一轮。202 仅代表受理，回填与继续生成均以 Provider 事件为准。批准云端工具及执行本机工具仍通过各自的流程。
5. 页面刷新后重新核验待办，已填未提交内容由当前页面内存持有。历史从原始调用与输出恢复。停止、已处理及过期调用均不可回填，写入结果未知时不会自动重发。续跑沿用当前轮的用量计数。
   已提交的回答同时在聊天正文显示「已回答」摘要，使用原题干和选项标签。摘要从会话中的原始调用与回填重建，不发送额外用户消息。执行过程中的澄清步骤只显示状态。

## Function 回填协调

已绑定会话核实版本时遇到 429、上游暂时不可用或网络异常，暂停派发并降回每次确认。SDK 最多在 1、3、8 秒后补查状态，
保留原绑定，不重放之前的批准。已撤权、版本不存在、已归档或声明不符时停止使用该绑定。

原待办消失时，手动重查按页定位本轮用户事件，只核对其后的记录。必须按原始线程核实唯一的原请求、参数、输出正文和错误状态，
才能记为已回填。核对通过后重新请求下一笔待办。缺少历史能力、跨轮、中断、证据不全或冲突时继续暂停。

同一 Kit Server 进程按会话串行处理 `kit_local_catalog`、`kit_local_call`、七项直调工具和 `kit_ask_user` 的回填，
包括跳过澄清。不同会话独立。这一约束不提供跨进程互斥，也不替代本机执行去重或云端工具审批。

1. 轮到当前请求时重新读取会话详情、分页历史和实时缓存。仅在尚未向 Provider 发送、且核验期间详情或缓存发生变化，或分页历史尚未追上 SSE 时，依次等待 150、400、1000 ms，最多重读三次。快照稳定即结束等待。
2. 发送前复核当前轮次、原线程、`request_event_id`、`call_id`、调用内容、待办和成员权限。其他调用先完成时，原请求仍须独立通过核验。若目标调用被中断、已完成、重复提交、身份或内容改变，或重读后仍无法核实，拒绝回填并返回 `409 conflict`。权限失效按原鉴权规则拒绝。
3. 重读只用于核验，不会重新执行本机工具。向 Provider 发出请求后，明确拒绝或结果未知均不自动重发。回填响应缺少唯一有效事件 ID 时，SDK 保留原结果，仅允许核对历史，不确认清单或重交结果。结果未知时保留账本保护，先核对原线程的历史与回执。按[接口诊断字段](interfaces.md#function-回填诊断)区分失败阶段，不能仅凭 Kit 的 409 判断 Provider 拒绝。

## 企业登录的交易归属

见[登录提供方注册](interfaces.md#登录提供方注册)。支持选源的客户端从本端能力读取公开描述，在授权前按标签页保存来源、客户端和 state，在回调时复核。跨窗入驻由受限桌面桥传递来源和一次性交易标识。服务端从请求指定的入口选择注册实例，不从令牌内容推断来源，也不把客户端回传的地址当成可信端点。会话恢复与退出继续使用原 Cookie 合同。

客户端须在恢复应用深链之前核对实际回调地址。去除 fragment 后，员工端须为发起时的站点根地址，管理端须为交易保存且与配置一致的 redirectUri。授权响应允许省略 `iss`，显式提供时只能出现一次且须与交易选定来源的 issuer 完全一致。地址或来源异常时不提交授权码。

## 为什么不用 EventSource

体验页需要携带 `Authorization`、需要在同一连接语义下做 POST 与中断、需要
自己控制重连节奏；`EventSource` 三者都做不到。因此统一使用 `fetch` + `ReadableStream`
读取 SSE 文本流，由 `@openagentkit/sdk/protocol` 的 `createSseParser()` 解析。

## 帧与连接（协议 3.0）

员工自助注册由 `login.member.registration` 显式开放，仅在员工密码登录开启时有效。注册经可信来源发送 `X-Kit-Session: cookie`，只创建本地员工，不签发或替换会话。成功返回 204 后再用密码登录。通信中断时不自动重试建号。

默认数据面要求登录。网页使用 Kit 会话 Cookie 和当前会话标识，脚本使用 Kit 签发的 Bearer；
两者均不在 URL 中传凭据。启用企业登录时，员工端经 Keycloak 验证企业身份后换取 Kit 会话。
关闭企业登录后，员工端通过 Kit 密码登录建立会话。两种登录的业务 SSE 都由 Kit 会话鉴权。
员工端与 Console 主动发起企业登录时均发送 `prompt=login`，要求 Keycloak 重新验证。
机密客户端可在发起登录时由 Kit 向配置的 Realm 提交 PAR，网页使用 Keycloak 返回的授权请求引用跳转，
并单独记录 Kit 返回的 `state`。网页读取授权码后清理回调参数，再向 Kit 提交授权码。
Kit 核对与浏览器关联的一次性状态，在换码前领取登录事务。换码后核对 ID Token 的签名、签发方、受众、有效期
和本次 `nonce`，并核对两枚令牌中的 `sub`，通过后才签发会话或返回待绑定状态。
登录、活动续期及退出的 HTTP 合同见 `docs/interfaces.md`。
启用 Console 企业登录时，管理端与员工端各自绑定授权交易、回调、Cookie 和会话标识。管理会话
同样在空闲 12 小时或登录满 7 天时到期，前台活动续期。管理员组和账号状态的复核结果最多使用 60 秒。
管理流在发送帧前检查当前权限，空闲连接也在复核期限到期时查询 Keycloak。失去当前授权、无法复核或
Cookie 过期时，对应调试与 Operation 流关闭。调试流可在关闭前返回 `unauthorized`，Operation
流结束后可由有权的管理会话读取持久化结果。
退出、企业绑定解除或令牌到期后，对应凭据建立的成员 SSE 发出
`error`（`code: unauthorized`、`retryable: false`）并关闭。客户端清理该身份的
状态并重新登录，不按断流恢复重连。仅关闭订阅不会向 Provider 发送 interrupt。
如果订阅在单帧异步鉴权期间被取消，服务端丢弃该帧。
客户端暂停读取造成背压时，服务端最多等待 250ms 写出认证错误，之后强制释放连接与
上游订阅；不能以保证错误帧送达为由无限保留已撤销的连接。

员工失去当前条目的最后一份读取权限时，已打开的会话 SSE 发出
`error`（`code: forbidden`、`retryable: false`）后关闭。当前实例在授权或组关系变更提交后
复核受影响的订阅，各实例转发帧与心跳时再查询当前权限。浏览器保留员工登录并刷新目录与会话详情。
React 和 Vue 在撤权后暂停订阅。新的详情请求确认同一会话恢复读取资格后，页面恢复历史并重建实时订阅。
窗口聚焦或重新可见会重新核对权限。若实时连接仍拒绝访问，自动重连至多一次。
仅失去 `use` 时，仍有 `read` 的会话可继续读取，新的执行操作返回 403。
消息发送与允许审批在本地受理记录提交后、调用 Provider 前再次复核权限。复核拒绝时撤销本次
受理记录和新增的 Turn 计数，保留此前采集的真实用量。
会话详情标记 `history_only` 时，React 和 Vue 通过 SDK 的 `historyOnly` 选项加载独立历史分页，
保持子线程与产物读取能力。

本节定义 Kit Server 的默认 wire protocol。自建后端原始流无需发送这些控制帧，接入规则见
下文「自建百炼后端的 ChatProvider 合同」。

事件正文始终是 SDK 的 `SessionEvent`，Kit 只扩展传输控制。业务帧使用标准 SSE `id:`
携带不透明的 `epoch:sequence` 游标；它不同于业务 `event_id`，同一业务事件的快照可以更新多次。

| 帧 type | data 形状 | 语义 |
| --- | --- | --- |
| `reset` | `{ session_id }` | 游标不可续传，开始重建 Provider 事件集合；保留本地乐观消息 |
| `event` | `SessionEvent` | 最新累计快照；SSE `id` 是本次传输游标 |
| `ready` | `{ session_id, after, replayed, cursor }` | 实时订阅就绪，已补发有效游标之后的实时更新；`cursor` 为当前传输位置 |
| `done` | `{ session_id, status, last_event_id, reason, cursor? }` | 流正常关闭；不替代业务事件的完成状态 |
| `error` | `{ code, message, retryable }` | 明确的流错误；按 retryable 决定重连 |
| `ping` | `{ t }` | 每 15s 保活；客户端 45s 无有效帧视为静默断流 |
| `operation` | `{ operation_id, phase, progress, message? }` | 控制面 Operation 进度 |

`reset/ready/done/error/ping/operation` 是传输控制帧，独立于消息归并。
连接初始可发送 SSE 注释 `: connected` 来刷新响应头。解析器忽略注释，客户端仍以 `ready` 帧判断会话就绪。
首次订阅从 `ready` 开始，游标失效时发送 `reset → ready`，有效游标先补发实时变更再发 `ready`。
空实时日志的起始游标为该连接世代的 `epoch:0`。首次和复位后 Client 在收到 `ready` 后
通过各自的 `/events` 分页读取历史，同时缓冲实时事件，合并后一次性发布并开放发送。
普通 Turn 结束和等待工具批准都保留连接；会话切换/卸载同时取消历史查询和订阅，
最后一个订阅者离开后，非 running 的 pump 释放上游连接；仍在 running 的回合继续在服务端
有界跟踪，以匹配本轮 Provider 终态并更新目录索引。当前脱离订阅的跟踪上限为 30 分钟，
到期释放内存与连接，不发送 interrupt，也不将超时推断为业务完成；后续查询仍按历史与状态对账。

## 默认 Gateway 与历史恢复

- 百炼历史显式使用 `event_format: "snapshot"`；流订阅 `event_deltas: ["message", "reasoning"]`。
  SDK 已合并内容分片，Kit 不重新解析 `raw`，也不再次追加累计正文。
- 百炼实时流可混合 `event_start.event`、`event_delta.event_id` 与完整业务快照。SDK 统一
  提取业务身份，将 `reasoning_delta.reasoning` 和 `content_delta.content` 累计为现有
  `SessionEvent`；这些封装类型不直接进入聊天展示。完整消息快照覆盖累计正文，独立的
  `session_status` 决定会话阶段；单条消息完成不能代替会话 idle。
- 完整正文调用 sanitizer 时传 `{ redact: false, truncate: false }`，不传 `includeRaw`；
  Provider 凭据、请求头和 SDK context 不进入响应，错误与日志仍脱敏。
- 每个 Session 共用一条上游连接，上游就绪后开放实时订阅。Chat 按升序读取历史，
  分页使用不透明 `page_token/next_page_token`，重复页游标明确失败。
  HTTP 历史与 SSE 的到达先后不代表快照的新旧；同 ID 重叠只接受相同快照或可证明的
  `in_progress → completed` 推进，丢弃迟到的 `in_progress` 降级。没有版本证据的冲突
  在发布前明确失败，保留此前已展示的消息。
- 用户消息及工具审批先等待订阅及历史加载完成，再 POST 一次。服务端按需校验本代上游
  的运行状态及待审批历史。SDK 的 `sendRemoteSessionEvents` 是通用发送入口。
- 服务端分别维护有界实时传输日志和业务状态证据，事件正文只在内存中。实时日志按已投递的
  实时快照去重。内部历史查询先读到的事件，随后仍可随实时流投递。浏览器 `after` 仅用于
  Kit 传输日志。日志被淘汰、epoch 变化或旧游标不可识别时发送 reset。

## 快照归并与 Turn

- 通常按 `event_id` 原位更新，相同快照幂等。等待项首次确认投递时移到实际投递位置，后续快照仍原位更新。撤回或迟到的旧 pending 不生成第二条用户消息。
  已完成事件不被迟到的 `in_progress` 降级。没有 Provider ID 的事件以传输身份区分。
- 字段缺失保留已有值；显式空字符串、`content: []` 和 `metadata.artifacts: []` 清除对应展示。
  Chat 从最新事件索引按线程重建消息，逐事件调用 Provider 的 `transformMessage` 策略。
  默认 `transformSessionEvent` 保留稳定分片 ID 以保护折叠状态，只合并相邻同类文本。
- `metadata.event_status` 表示单条消息生命周期；`metadata.status`/`content[].data.session_status`
  表示会话状态。`idle + requires_action` 是等待批准，不是正常完成；子线程 idle 不结束主 Turn。
- 目录运行态由完整事件账本与受理中的 pending turn 共同推导。发送受理时只记录
  `client_message_id`、Provider 回执事件 ID 和发送前状态标记，不保存消息正文；pending turn 在
  本轮用户回显与主会话终态形成匹配证据前保持 running。历史或重放中的旧 idle 不得清除它。
  存量 `running` 行仅有建流前详情作为状态证据时，列表仍可通过最新 Provider 详情和历史投影对账。
- 工具调用/结果按线程与 `call_id` 关联，同名并发不能按名称误配。参数与输出保留字符串或对象。
- Artifact 优先取 SDK 派生的 `metadata.artifacts[]`，单数 `artifact` 仅作兼容。SDK 从已识别的
  `mark_artifacts` 工具结果提取文件；该数组不是 Provider 原生 SSE 字段。
- 未知事件和内容块保留，通过安全文本/JSON 兜底展示，不执行 HTML 或自动加载未知资源。
- 乐观消息独立于 Provider 索引，按 `client_message_id`/POST 返回事件 ID 对账；reset 保留本地
  pending/failed，切会话后的旧回调被 generation 隔离。连接断开不伪造完成、不自动重新发送。
  重建继承已知身份的首次位置和相同快照的原观察次序；旧 idle 不能因回放获得新位置而
  解锁尚未回显的发送。真实回显及本轮完成状态仍可在恢复后结束 Turn。

### 员工主会话历史分页

启用 MongoDB 回写时，历史接口的 `page_token` 以 `kitm1.` 开头，绑定已发布副本的版本与回放位置。
客户端原样传回该游标。服务端按本轮 Provider 列表的位置解释 `after_id`，续页不再读取云端。
后台重建期间、版本变化或收到旧版仅含序号的游标时，服务端返回可重试的 `provider_error`。
客户端丢弃本轮尚未发布的所有分页，从首页重新读取。实时 SSE 游标不受此规则影响。
`KIT_MONGODB_URL=off` 时，员工历史使用 Provider 的分页游标。

## 默认链路的重连与取消

上游连接中断会结束当前 SSE 世代。Controller 按指数退避（500ms 起、最大 15s、8 次、±20% jitter）
重连 Kit Server，携带最后成功消费的传输游标。新世代通过独立分页恢复历史。

| 情况 | 处理 |
| --- | --- |
| 网络错误 / 意外 EOF / 静默超时 / 可重试流错误 | 带 after 退避重连；不重发用户消息或审批 |
| 网页前台交互 | 限频调用 Kit 活动接口，以服务端给出的会话到期时间为准；后台轮询及 SSE 心跳不续期 |
| 已签发的 Kit 会话失效或标签页切换身份 | 释放旧身份的客户端与 SSE，再读取当前成员；旧身份的草稿与流不得继续发送 |
| 首次企业登录兑换收到 `403 oidc_onboarding_required` 或 `status=onboarding` | 展示无个人信息的欢迎弹窗，等待「直接进入」或「关联已有账号」。直接进入传 `action=enter`，一次创建无密码成员并绑定。Cookie 客户端携带一次性 state 完成操作并回读会话。取消调用 cancel，结果未知先核实会话，不自动重做写入 |
| 企业登录收到 `403 member_not_bound` | 提示员工联系管理员绑定企业账号 |
| `/events` 上游限流或临时故障 | Gateway 保留 `retryable: true`。Controller 退避后重新订阅并恢复历史 |
| 401/403、协议版本冲突、不可重试 Provider 错误 | 停止自动重试，提示具体原因 |
| reset | 连接就绪后重新请求历史并原子重建事件集合，保留乐观 overlay |
| done | 关闭传输，不把未完成消息直接标为完成 |
| 主动 abort / 会话切换 | 释放 reader、定时器和上游订阅，不重连、不交付已取消的缓冲帧 |

## 自建百炼后端的 ChatProvider 合同

体验页使用公开 `createSessionEventChatProvider` 和显式 `useChat({ sessionId, provider })`。
标准事件模式必填 `listEvents` 与 `stream`。后端在实时订阅就绪时发 `ready`，Client 通过历史
分页恢复消息并通过 `after` 配置传递不透明变更游标。工厂不内置 URL、鉴权或版本头，
这些由示例配置提供；无有效帧超时和自然断流继续报可恢复错误。
同一工厂可配置自建后端的路径、HTTP 方法、JSON 包装与线程页顺序。原始百炼 SSE 仍走
`createBailianChatProvider`；二者交付同一 `SessionEvent`，不重复转换标准事件。
标准事件工厂默认等待 `ready` 最多 30 秒，45 秒无有效帧中断；配置只能取正整数。
Controller 从收到 `ready` 开始给完整历史分页单独计时 30 秒，超时会取消本次查询和订阅并退避重试。

`ChatProvider` 复用 `stream`、`sendMessage`、`interrupt`、`toolApprovals`、
`submitToolApproval`。标准纯实时接入还提供 `listEvents(sessionId, options): Promise<EventsPage>`。
在适配器内已经处理历史重建的原始流 Provider 继续交付完整的回调生命周期。
显式 Provider 仅替换该 `useChat` 的后端接入；Kit Server HTTP 协议、默认方法和默认值不变。

可选 `listThreads(sessionId, { limit?, pageToken?, signal? })` 返回线程摘要分页，
`listThreadEvents(sessionId, threadId, options)` 返回 `EventsPage`。两者统一使用
`next_page_token`；Provider 的事件页在页内按时间升序，下一页表示更早历史。
默认 Kit Client 与百炼标准操作预设负责将 HTTP 的最新在前顺序反转；Controller 不猜测时间排序。
未实现查询的旧 Provider 仍可显示 SSE 已知子线程，`historyAvailable=false`，不显示无效分页入口。

### 主子 Agent 与补充历史

- `metadata.thread_id` 是事件归属；只有 `sthr_*` 属于子 Agent，`thrd_*` 留在主 Agent。
  缺失时兼容 `metadata.session_thread_id`；`to_session_thread_id`、`from_session_thread_id`
  以及转交事件数据中的引用只用于发现子线程，不改变消息归属。
- `session_status` 始终是会话状态；`thread_status` 只更新对应子 Agent。子线程 idle、分页
  返回的旧状态、线程选择与历史加载都不能改变主 Turn、审批或 Session SSE 的 `after` 游标。
- `ready` 后查询线程列表，实时事件也可发现新线程。首次选择加载最新一页，加载更多向前
  合并；再次选择刷新最新页并保留已加载的旧页。每个 Thread 独立保存 loading/error/cursor。
- 补充历史与实时事件按 `event_id` 合并完整快照；请求期间到达的实时更新优先，completed
  不回退。历史加载不调用主 Store 的 `applyEvent`，不改变乐观消息或审批覆盖状态。
- Session/Provider 切换与卸载取消查询，代次检查丢弃迟到结果；Session SSE reset 使补充
  历史失效并在 ready 后重新加载，防止已撤回事件复活。切换线程不重新建立 Session SSE。
- `useChat().multiAgent` 提供共享的展示数据与动作。`Chat` 在主消息流的派发位置展示子 Agent 卡片，
  展开后可查看只读历史。`SubAgentPanel` 使用同一快照在资源面板展示派发记录和执行详情。
  展开子线程时保留主输入区、草稿、附件和审批，主输入区可停止整轮执行。

Provider 还可提供 `transformMessage({ messages, event, identity, turnId })`，返回
`{ messages, artifacts? }`。这是浏览器内的展示转换策略，不是新增后端操作或 SSE 字段。
`messages` 是当前线程在本次重建中的临时消息数组，可修改或返回替代数组；`identity` 来自
Chat 的稳定事件身份。策略不修改事件、不缓存跨调用消息，必须保留稳定消息及分片 ID。
会话投影提供可选的 `turnId`，工具请求和输出按主轮、线程、工具类型及调用 ID 配对。
引导消息保留独立气泡，不切断同轮工具。独立调用 `transformSessionEvent` 或 `mergeEvent`
时若省略 `turnId`，沿用最近一条用户消息作为边界。兼容缺少调用 ID 的旧工具输出时，只在同轮、同线程、同类工具内配对唯一候选。
Chat 持有返回结果、事件账本、执行与审批状态；改变展示不能绕开发送或审批约束。
两个内置工厂均使用 `transformSessionEvent`；旧 Provider 省略此项时采用同一默认规则。

`stream` 负责一次订阅，接受 `AbortSignal`，通过 `onReset/onEvent/onReady/onDone/onPing`
通知 Controller。`onEvent` 必须提供 SDK `SessionEvent`；生命周期通知不等于自建后端必须
发送同名 SSE 帧。`onReady` 只表示历史与实时重建完成，`canSend` 还受执行与审批状态约束。
订阅重试由 Controller 调度，Provider 不应嵌套自动重连或重发写操作。

### 原始流接入与最小后端合同

`createBailianChatProvider` 接受一个 `RequestClient` 与以下六项操作配置，生成五方法 Provider。
每项操作由 `buildRequest(input, context)` 返回 `{ path, init? }`，由
`mapResponse(response, { input, signal })` 返回业务结果；HTTP 统一通过 Request 执行。
旧自由请求回调配置已迁移，见 ADR-0008。

| 操作 | 输入与必需结果 |
| --- | --- |
| `openStream` | 输入 `{ sessionId }`；映射返回 `{ response: Response, ready: Promise<void> }`，body 为百炼原始 SSE，ready 代表真实上游订阅已建立 |
| `listEvents` | 输入 `{ sessionId, pageToken? }`；返回 `{ events: Record<string, unknown>[], nextPageToken?: string \| null }`，原始历史完整升序，分页游标不透明 |
| `sendMessage` | 输入 `{ sessionId, body }`；返回真实 `session_id/accepted/event_ids`，保留乐观消息身份 |
| `interrupt` | 输入 `{ sessionId }`；返回实际中断受理结果，不伪造执行已结束 |
| `toolApprovals` | 输入 `{ sessionId }`；返回最新 `requires_action`、batch/call 身份及完整请求参数 |
| `submitToolApproval` | 输入 `{ sessionId, decision }`；返回正式 allow/deny 的受理结果，后端再次校验权限与待办 |
| `listThreads`（可选） | 输入 `{ sessionId, limit?, pageToken? }`；返回 `SessionThreadsResponse` |
| `listThreadEvents`（可选） | 输入 `{ sessionId, threadId, limit?, pageToken? }`；返回完整原始快照页，页内升序，下一页为更早历史 |

操作配置不规定固定 URL 或响应包装，不增加 `docs/interfaces.md` 中的 Kit Server op。
创建 Session、会话列表和文件仍使用调用方后端。URL 来自明确运行时配置；Request 的动态
headers 只提供应用身份，百炼凭据保留在后端。原始适配器只提交一次写请求，不自动重试。

`createBailianThreadOperations({ basePath? })` 预置百炼标准
`GET /api/v1/agentstudio/sessions/:sessionId/threads` 与
`GET /api/v1/agentstudio/sessions/:sessionId/threads/:threadId/events`，使用 `limit/page`，
并映射 `{ data, next_page }`；调用方可更换代理前缀或覆盖操作的请求/响应映射。
此预设仅包含两项线程查询，不声称自动解决自建后端的订阅 ready 或应用身份认证。
每次线程历史查询创建独立 SDK normalizer，只接受完整快照页，不要求主会话状态事件，
也不触碰活动 SSE 的累计分片状态。没有独立线程 SSE、创建/归档线程或子线程输入能力。

Provider 将同一取消信号用于构造、鉴权、请求和响应映射；`init` 不允许覆盖 `signal`。
`openStream.mapResponse` 必须返回仍可读取的 body 和独立 ready Promise，不读取 body，
也不先等待 ready。连接超时覆盖上述步骤、就绪和完整历史；迟到响应仍关闭，取消后停止交付。

原始 SSE 经通用 parser 解帧，不能传给只认识 Kit 控制帧的 `decodeFrame`。UTF-8 跨块、
CR/LF/CRLF、多行 `data`、注释心跳与业务 JSON 分别处理，业务对象交 SDK
`createBailianSessionEventNormalizer` 累计转换。正确的未知事件保留；非法 JSON、关联字段
缺失及无法支持的恢复合同明确失败。SDK 仍默认脱敏、截断；Kit 完整事件路径显式传入
`{ redact: false, truncate: false }`，不输出 `raw`，错误只使用安全摘要。

### 就绪与历史交叉

1. 打开流并立即读取、缓冲实时事件；同时等待上游就绪信号。
2. 确认上游就绪后发 `onReset`，以升序读完历史分页。
3. 通过 SDK 合并历史和缓冲流，保护已完成快照，核对当前会话状态与审批身份。
4. 发 `onReady`，store 原子替换 Provider 事件并保留本地乐观消息，之后继续交付实时更新。

空闲会话也必须能完成此流程；不能等第一条业务消息才宣布 ready。
代理 HTTP 200 只有在后端明确保证「上游订阅建立后才发送响应头」时才可作为就绪依据。
也可提供独立握手信号；该信号由接入方实现，Kit 不猜测后端已就绪。
就绪等待、历史和 reader 任一失败都取消本次尝试，不能先允许发送再修补历史。

相同 `event_id` 允许快照更新，不能只按 ID 丢帧。历史和实时交叉到达时以事件身份、
完成状态及可验证顺序决定有效快照；不能让较早的缓冲业务状态覆盖较新的历史状态。
同一实时连接中已缓冲事件的到达顺序是已知的，不因两个新身份的 `created_at` 相同而拒绝；
同 ID 状态更新也要保留更新发生的顺序，不能只覆盖首次出现的位置后丢掉后续状态变化。
消息的展示位置仍按首次出现固定。历史与实时之间无法验证的先后关系继续明确失败。
对于历史中不存在的新消息或推理，先在首次观察位置合并缓冲的同 ID 累计快照，再判断与
历史的顺序；`event_start` 缺少的 `created_at` 可由同 ID 后续快照补齐，已提供的创建时间
保持首次定位依据，不随后续快照移动消息。不会保留每条增量
对应的累计全文副本，也不会将会话状态更新折叠到首次观察位置。若同 ID 的全部快照仍缺少
定位时间，不能借用相邻事件或本地时间；非空历史恢复继续拒绝 ready。
重建期间，同 ID 的历史与缓冲快照发生冲突，又没有版本证据或明确的进行中到完成转换时，
必须拒绝本次恢复；`created_at` 只是创建时间，不能作为同 ID 更新的版本号。
仍未匹配到消息身份的孤立 `object: "content"` 不能被当作空历史而忽略：旧内容帧通过
`msg_id` 关联，`event_delta` 通过 `event_id` 关联；关联未解决时拒绝 ready。缺少足以判断
当前会话状态的证据时同样报告恢复错误，不能默认推断 idle。

### 重建、错误与清理

- 首版每次连接完整重读历史，不向百炼传递 Kit `after`，不把 SSE `id` 或业务 `event_id`
  当作逐帧回放游标。默认 Kit 模式仍使用原有 `after` 续传。重建成本随历史增长。
- `in_progress` 历史没有分片水位：保留可确定的展示、身份与执行状态，不将正文作为新 delta
  的追加基线。恢复等待权威完整快照，不能承诺断流期间逐字连续；迟到进行中帧不能降级完成快照。
- 历史分页、就绪等待、实时静默、单帧与缓冲队列都有有限边界。达到上限或分页循环时失败，
  不截断历史、不丢帧后继续宣布 ready。每次订阅独立保存转换与缓冲状态。
- HTTP/流内协议错误按 `KitError.retryable` 决定是否重试；401/403 和合同错误停止自动重试。
  原始流自然 EOF 与静默超时均报可重试错误，不合成业务成功。普通 Turn 完成或审批等待
  继续保留订阅；停止受理不等于执行结束。自定义 `ChatProvider` 可通过 `onDone` 通知明确的
  传输结束；原始适配器不臆造百炼的结束标记，也不解释 Kit `done` 或 OpenAI `[DONE]`。
- abort 同时终止 reader、就绪等待、历史查询与排队交付，并清理定时器、缓冲与 SDK 状态。
  切换 Provider/Session 后旧回调不能更新新会话。断流恢复不重发消息、批准或拒绝。

原始适配器可通过以下正整数配置调整边界，不改变默认 Kit transport 的设置：

| 配置 | 默认值 |
| --- | --- |
| `connectTimeoutMs`（握手与完整重建总时限） | 30000 |
| `idleTimeoutMs`（无有效帧或心跳） | 45000 |
| `maxBufferedFrames`（实时缓冲数量） | 1024 |
| `maxBufferedBytes`（实时缓冲字节） | 8 MiB |
| `maxHistoryEvents`（单次完整重建事件数） | 10000 |

## 远端回合执行时间

SDK 的 `providerTurn` 从主会话 `session_status` 投影。运行区间由 Provider 事件的 `created_at`
确定。审批等待及重新调度暂停累计，`idle + end_turn` 确认正常完成。时间戳缺失或顺序无法核对时，
完成回合的 `activeMs` 为 `null`。乐观发送、订阅状态、子线程和传输结束都不构成本轮时长或完成证据。

## 工具审批

`tool_approval_request.content[].data` 中的 `batch_id + call_id` 标识批次内的调用。跨轮用请求事件 ID 区分重用的批次和调用。请求包含工具名、
冻结参数、`tool_type: builtin|mcp` 及可选 `server_label`。当前有效集合由最新主会话
`session_status.content[].data.stop_reason` 的 `requires_action/pending_batch_id/pending_call_ids`
决定，不能用历史请求独自激活批准按钮。信息不完整时仍阻止普通发送。

- 查询：`GET /api/kit/sessions/:id/tool-approvals` 返回当前集合及请求详情。
- 决策：同路径 `POST { batch_id, call_id, request_event_id?, result: "allow"|"deny", deny_message? }`，一次一个调用。
  SDK 和确认卡携带所见请求的 `request_event_id`，旧客户端可省略。服务端使用已核对的请求事件区分提交记录和批准回执，不将新增字段转交上游。已核对归属的 Inbox 新轮和保留 next_turn 标记的同轮引导允许人工批准内置只读请求。澄清和只读审批按主轮起点、有效用户输入和请求身份核实，允许用户回显晚于 running 和请求。两者均不继承上一轮写授权或本机绑定。拒绝原因可选且最多 200 字符。
- 员工会话按原绑定的目录条目 ID 校验。条目已软删或绑定无法解析时，两种审批决定均返回 403，
  因为处理审批可以恢复执行。本人仍可读取历史和审批状态，或请求停止。
- 服务端校验归属、最新 pending、匹配请求和已有响应；同一审批串行，过期或已处理返回 409。
  通过 SDK 发 `tool_approval_response`（`role: user`），子线程身份从请求推导。
  审批刷新结合共享缓存已知的状态更新次序、完整历史和查询期间实时变化；历史数组的
  最后位置不能替代同 ID 快照的更新时间。无法判断先后的冲突须拒绝查询与提交，
  不能用旧缓存复活已经撤销的审批。
  若历史中相邻主轮终态复用同一 ID，两次 `idle` 除时间外完全一致且时间严格递增，中间只有一个不同 ID 的主运行状态且时间落在两者之间，才可在版本核对时排除旧终态。审批时间线仍保留原始轮次边界。中间存在审批、等待或重调度时不套用这条例外。
- 审批卡在消息流内完整展示冻结参数（摘要 + 可展开原文）；允许与拒绝都是一步直提，
  不提供自动批准或参数编辑。提交成功仅表示已提交，后续执行和剩余审批由 Provider 事件确认。
  网络结果不明先查询，不自动重发，再次提交须人工确认。
- 提交前查询若因新事件或重建而失效，本次决定必须拒绝，不能沿用旧缓存发送；用户刷新待办
  并重新确认后才可再次提交。完全相同的重复快照不使查询失效，查询返回的参数变化仍须重新审查。
- 普通 Sender 在 requires_action 时保留草稿并禁发送；审批状态可以刷新，也可请求停止。
  生命周期 apply/destroy/publish 等原有 plan/confirmation 闸门不因此改变。

自建后端由 `ChatProvider.toolApprovals/submitToolApproval` 提供相同语义，地址由调用方决定；
上述 Kit HTTP 路径仅用于默认模式。Controller 提交前刷新与参数比对保护用户审查过程，
不能替代自建后端的身份、归属、当前 batch/call 与重复响应校验。

## 错误模型

统一 `KitError`：`{ code, message, message_key?, message_params?, details?, retryable }`，
HTTP 与流内共用一套 code。`message` 保留给日志和旧客户端兜底；新客户端优先按稳定的
`message_key` + `message_params` 查词表，服务端不读取 `Accept-Language`。

| code | HTTP | 含义 |
| --- | --- | --- |
| `invalid_request` | 400 / 413 | 参数校验失败（zod 详情在 `details`）；请求体超上限时用 413 |
| `unauthorized` | 401 | 缺身份或令牌无效 |
| `forbidden` | 403 | 身份有效但无权（含访问他人 session） |
| `not_found` | 404 | 资源不存在或不属于当前身份 |
| `conflict` | 409 | 状态冲突（如向已终止会话发消息、附件仍在扫描未就绪 → `retryable: true`） |
| `confirmation_required` | 428 | 破坏性动作缺少有效确认令牌 |
| `quota_exceeded` | 403 | 月度额度耗尽（`details` = `{month, limit, used, remaining, reset_at, metric?}`）；本地成员 metric 为 `tokens` 或 `active_seconds`，无 metric 为兼容 Credits；拒绝不写 Turn 账本，前端保留草稿并提供检查额度入口 |
| `request_pending` | 409 | 已有一条待审批的提额申请，不能重复提交 |
| `rate_limited` | 429 | 触发按 subject 的令牌桶限流；`retryable: true` 且带 `retry-after` 秒数 |
| `provider_error` | 502 | Provider 返回错误。连接和审批错误，以及下载遇到的上游 401，均使用安全摘要 |
| `not_implemented` | 501 | 该 op 尚未实现（对照 `docs/interfaces.md` 状态列） |
| `internal` | 500 | 未分类服务端错误 |

## 确认令牌（破坏性动作）

```
POST /api/admin/resource-drafts/:name/resources/plan
  body { action: "publish" }
  → 200 { data: { plan_id, confirm_token, diff, destructive, expires_at } }
POST /api/admin/resource-drafts/:name/resources/publish
  body { plan_id, confirm_token }
  → 202 { data: { operation_id } }
```

会话级破坏性动作走同一条闸门（`action: archive | delete`）：

```
POST /api/kit/sessions/:sessionId/plan     body { action }
  → 200 { data: { plan_id, confirm_token, destructive: true, expires_at, diff } }
POST /api/kit/sessions/:sessionId/archive  body { plan_id, confirm_token }
DELETE /api/kit/sessions/:sessionId        body { plan_id, confirm_token }
```

- 字段名一律 snake_case（与 openapi.json 一致）；token 是服务端 HMAC 签名的一次性串，
  绑定 `plan_id + 动作 + subject`，默认 TTL 5 分钟；
- 消费即失效（重放 428）；空/畸形令牌先被 schema 拦下（400 invalid_request）；
  有实际资源变更的发布即使 `destructive=false`，也必须展示 diff 并由用户显式确认；
  声明与 state 都为空的只读空计划不触发发布或远端写入。
- Plan diff 条目可带 `summary_key` + `summary_params`；客户端按自身命名空间渲染。
  旧 `summary` 是服务端/SDK 自由文本，只作技术详情或旧客户端兜底，不作为本地化主文案。
- **服务端与脚本不得代替用户作出确认**，不存在 `--yes` 或固定确认标记的旁路。
  已授权拥有的临时调试 Session 可按页面生命周期准备删除计划并携带有效令牌清理，
  不授权自动删除成员会话、他人资源或结果未知的批次。
- UI 展示与服务端闸门分别遵循合同：Web / chat-ui 使用 AlertDialog；Console 可使用
  受管焦点的 antd Modal。模版上下架单次说明目标/影响，模版删除按接口约定只展示确认提示；
  这些展示例外不取消计划及令牌校验（ADR-0015）。
- 模版编辑/历史应用与限额更新是已有本地配置接口：前者确认生效影响并校验 `base_version`，
  后者展示配置差异；不能凭 UI 确认要求臆造 SDK apply、Plan 或令牌字段。

### 资源批次审阅与长任务恢复

Kit 只提供 `/api/admin/resource-drafts/:name/resources` 的 YAML 批次发布；目录 Project、
Build、源码版本、Restore 和目录锁执行链路已经退役（ADR-0018）。历史 DTO 中的 Project 命名
及旧 Operation 记录不表示仍支持这些入口；现行操作以 `interfaces.md` 的 op 表为准。

批次 Plan 绑定管理员主体、Kit revision、当前 YAML 哈希、上传内容哈希及 SDK 返回的 `resource-plan-v1:` 语义指纹；
执行前在批次互斥保护下重新规划核对，匹配后执行同一 SDK 计划。前端不调用目录 Build，接口不暴露源码路径或 SDK state。
仅当执行中发起创建 Agent 请求时，Kit 随原有工具注册七项固定工具、`kit_local_catalog`、`kit_local_call` 和 `kit_ask_user`，保留其余配置和指令。
发布计划摘要列出受管入口，整组声明参与指纹核验。不可通过 YAML、HTTP 入参或用户消息切换调用方式。
此行为沿用同一发布确认，不增加手工配置或补录接口，不修改历史 Agent、版本和会话。
成功证明与回执先持久化，再清理临时声明和 state；部分成功或重启中断保留现场，禁止自动重发（ADR-0017）。

批次 Publish 受理后立即返回 operation_id，后台执行；Operation SSE 每次连接先
返回当前完整快照，再推送阶段、脱敏日志、结果与终态 done。客户端从持久的 ID 恢复观察；
自然 EOF/45 秒静默超时重连观察流（500ms 起、最大 15 秒、8 次、±20%），不重发写请求。
迟到的初始 GET 不能覆盖较新 SSE。服务重启后 pending/running 标为 failed/interrupted，
提示远端结果待核对，不自动重跑。
阶段和日志写入失败时，服务端仍尝试保存执行结果和终态。

发布 Operation 额外提供可选 `publication` 与 `error_details`，HTTP GET 与 SSE 使用同一快照合同；
旧记录缺字段时仍按原 `status/result/error` 读取，不推断历史执行结果。
`publication.outcome` 为 `succeeded | failed | partial | unknown`，`mutation_started` 表示是否已调用 Provider 写方法。
逐资源结果只含类型、逻辑键、`succeeded | failed | skipped | unknown`、已知 `remote_id/version` 与安全错误信息。
`error_details` 只含 `code/phase/retryable/mutation_started/http_status?`；不传 SDK 原异常、错误字符串、原响应、Plan 或 state。
`retryable` 表示临时性错误，不授权重发写操作。SDK 已开始写入后异常保守标为 unknown。
SDK 完成后 StateBackend 最终保存失败仍保留已知结果；绑定、成功证明、回执和清理失败各自标记阶段。
执行报告成功不能替代完整成功证明，不能据此自动生成回执或跳过收尾校验。
多步创建失败时，报告保留 Provider 已返回的父资源身份（例如 Vault 已创建、Credential 创建失败），
但未完成的资源不写成已收敛的 SDK State；删除完成后也保留此前已知的资源身份供核对。

批次 `recovery_action` 由服务端持久阶段与成功证明决定：`replan` 允许重新准备并显式确认，
`read_result` 只允许读取核对，`finalize` 只补回执/清理，`none` 表示已完成。
部分成功、未知结果与中断的原批次仅允许读取或按成功证明收尾。待核对的终态批次从本人活跃批次中移出，可按原 ID 读取结果。
管理端观察到本次 Operation 失败后，先读取批次的恢复动作。读取期间显示进度，
批次允许读取核对或重新计划时，只弹出失败 Toast 并重置表单。读取失败或超时时保留重新读取入口。
明确未写远端的旧草稿按原有权限丢弃，结果待核对的批次保留供查询。
下一次发布使用初始 YAML 和空 SDK state，单独生成计划并显式确认。观察流中断时继续核对原 Operation。
展示历史结果时独立读取 Operation 明细，读取失败或迟迟未返回只影响展示，不阻塞服务端允许的动作；
迟到的旧报告不能覆盖新一次发布结果。`finalize` 返回 409 时保留服务端错误与收尾入口，
不得回退到 Plan；仅未提供 `recovery_action` 的旧响应沿用原 409 兼容分支。

管理员调试沿用同一 Kit v3 SessionEvent、共享上游订阅、独立历史分页与 after
游标恢复，仅入口改为 `/api/admin/debug/sessions/:id/*`。普通 Turn 结束仍保持连接；审批、
消息发送不会因重连重发。会话和文件的 admin_debug 用途及管理员主体在每次访问时检查。

## 用户会话归档、删除与成员用量保留

归档和删除都沿用 plan → 展示影响 → 用户显式确认流程，确认计划绑定本人目标会话。
Kit 以 Provider 会话详情 GET 的明确 404 判断远端缺失。归档、中断或 DELETE 请求返回 404 时，
须查询会话详情核对；详情仍可读或读取失败时保留本地索引。核实远端缺失后，同一次确认操作
完成清理并返回成功。Kit 在同一事务中移除索引、保留成员会话归属并标记已删除。已有用量记录
保留数值与采集时间，尚未采集的指标保持未知。

以下停止与采集流程针对远端仍存在的本地成员 `purpose=experience` 会话。成员用量统计也以本地成员的体验会话为范围。

1. 确认后取得当前会话的删除互斥，拒绝新的消息、审批恢复、手动中断或归档等冲突写入，等待
   已受理的写请求结束；其他会话不受影响。
2. 查询 Provider 状态。`running`、`rescheduling` 或 `idle + requires_action` 尚未结束，
   发出 interrupt 后轮询确认。详情没有 `stop_reason` 时，还要核对分页历史中的主会话状态。
   主会话历史仍为 running 时，不能仅凭详情 idle 或无需审批认定结束。中断请求成功、
   单条消息完成或 SSE 断开，都不能代替执行结束确认。
3. 确认停止后重新读取详情，获取 Provider **当次返回的最新累计值**。输入、输出 token
   必须存在且有效；缓存与时长缺失可保留为部分统计，不补零。将该快照在 Kit 数据库中成功
   提交并封存，拒绝迟到后台采集覆盖。
4. 启用回写时，首次远端 DELETE 之前必须补同步完整正文。超时或失败时不发 DELETE，
   返回可重试的 `409 conflict`，`details.stage=delete`、`deletion_uncertain=false`。
   已经发过 DELETE 且结果不明时，重试先核实远端状态，保留写保护并跳过补同步。
   此时即使新的请求尚未发出就耗尽预算，也必须保留 `uncertain` 和此前的删除事实。
5. 确认远端已删除后，先封印并逻辑删除 MongoDB 正文，再在事务内移除会话索引，保留成员归属、Agent 与数值快照，
   继续参与成员累计统计。用量表不存储会话正文。

旧身份的非成员体验会话同样遵循补同步、删除阶段和写保护规则。此类会话无需成员用量采集，
完成本地清理时在同一事务中移除会话索引和删除阶段。

停止确认、详情获取或快照保存失败均不发 DELETE，返回可重试的 `409 conflict`。
错误的 `details.stage` 区分 `stop`、`capture`、`delete`、`finalize`；
`execution_stopped` 明确执行是否已停止，防止用户把「删除失败」误认为任务仍在继续。
已停止但保存失败时，应提示「执行已停止，会话未删除，请重试」，不得自动恢复执行。

默认停止与删除协调总超时为 30 秒，状态轮询间隔 500 毫秒。已发出 DELETE 后的网络错误
可能代表远端已经删除或仍在执行。连接重置、SDK 网络异常与本地超时都按结果不明处理；
随后 GET 仍能查到会话也不能证明 DELETE 未被受理，不能据此解封快照或恢复写入。
超时或无法确认结果时，返回 `deletion_uncertain=true`，保留快照、删除阶段及写入
保护。用户重新取得计划并显式确认重试后先核对状态；进程重启也不能丢失这项保护或重放
旧确认操作。重试必须获取新计划并再次确认；确认令牌的进程内消费记录仍遵循单实例约束。
确认远端已不存在但本地收尾失败时，保留已有用量、删除阶段和写入保护，提示本地状态待恢复。
从 `deleting` / `uncertain`
恢复后，重新采集快照不能将持久阶段退回 `captured`；后续数据库写失败或进程退出，也须
保留此前已发出 DELETE 的事实，以便再次确认时根据明确 404 完成本地收尾。

发出中断后采用保守的写保护策略：停止确认、后续采集或保存失败都保留保护，直到用户显式
确认的删除流程完成。原执行可能自然结束，重试查到 idle 不能证明旧 interrupt 请求已经
结束，因此不能在后续失败时解锁；重启恢复同样不能丢失这项保护。尚未发出任何中断或
删除、也没有遗留保护的普通采集失败可释放本次锁。审批历史等待超时会取消本地等待并释放订阅。

Kit 向 Provider 发送成员会话的 DELETE 之前会持久化有效的用量快照。Provider 的统计写入
与停止状态尚未验证具有事务一致性，因此不将快照用于最终账单结算。若会话已在 Kit 之外
被删除，末次未采集的用量无法补算。

## 附件与文件挂载

```
POST /api/kit/files                       multipart 字段 file → 201 { data: { file_id, filename, size } }
POST /api/kit/sessions                    body { agent_slug, files: [{ file_id, filename?, mount_path? }] }
                                          → 201 { data: { session_id, …, files: [{ file_id, mount_path }] } }
POST /api/kit/sessions/:id/messages       body { text, attachments?: [{ file_id, filename?, mount_path? }] }
                                          → 202 { data: { session_id, accepted, event_ids } }
```

- 挂载入口只有**运行时挂载**（端点实测 2026-11-02、沙箱物化判定 2026-11-03，矩阵见
  `docs/research/bailian-session-file-mount.md`）：
  - **新建会话**：客户端把附件放进 `POST /api/kit/sessions` 的 `files`；服务端建会话后立即经
    SDK 公开 API `mountRemoteSessionResource`（provider `POST /sessions/:id/resources`，
    `type: "file"`）逐个挂进 sandbox 再返回 201。挂载失败视为建会话失败：回滚已挂载资源并
    删除刚建的 provider 会话；
  - **已有会话随消息**：`messages.attachments` 非空时，服务端先挂载再发送；**发送失败自动
    卸载回滚**。管理员调试会话不开放随消息挂载（仍 400）；
  - 为什么不走创建时挂载：`POST /sessions { resources: [{ type: "file_resource", … }] }`
    返回 200 且 `GET /sessions/:id` 在 `resources` 里回显绑定，但**沙箱不物化**（agent bash
    报 `No such file or directory`）——比拒绝更隐蔽；SDK 0.8 发的 `type: "file"` 被判
    `400 Invalid resource`，顶层 `files: [...]` 也是假成功（200 但不挂载）。创建载荷对文件
    只有陷阱没有正路，`GatewayCreateSessionInput` 刻意没有 `files`；gateway 的
    `src/gateway/bailian/bailian-rest.ts` 窄口子只承载版本绑定与记忆/密钥资源（上游修复后删除）；
  - 运行时挂载不产生会话事件，也**不会**出现在 `GET /sessions/:id` 的 `resources` 回显里——
    本地 `kit_sessions.files_json` 是展示权威；
- `mount_path` 省略时由服务端解析为 `/mnt/session/uploads/<安全文件名>`（bailian sandbox 前缀是
  `/mnt`；文件名只取 basename、剥前导点、空白转 `_`，同会话内重名自动加 `-2`，建会话挂载与
  随消息挂载共用同一去重集合）；显式 `mount_path` 必须是绝对路径，运行时挂载的前缀合法性由
  SDK 校验（`/mnt/session/uploads/…` 或 `/uploads/…`）；
- 挂载映射只有 mount 响应本身（含 provider 侧内部副本 `file_id` 与资源 id `sesrsc_…`），
  本地 `kit_sessions.files_json` 只是冗余索引；文件内容**不进** kit 数据库
  （不变量：运营库不落事件正文，也不落文件字节）；
- **消息气泡的附件展示**：provider 事件不带附件信息，客户端展示分两段——发送期间的乐观
  气泡由前端自带 attachments；刷新后的历史重建依赖会话详情的 `message_files`（按发送响应
  `event_ids` 关联，落 `kit_sessions.message_files_json`）。`event_ids` 与乐观气泡 ack 匹配
  同源，provider 回显的 `event_id` 命中关联即补附件分片；Chat Store 侧回显替换与 `setMessageFiles`
  注入两条来源按 `file_id` 去重。首条消息（新建会话）会同时传建会话 `files` 与消息
  `attachments`：服务端对已绑定 file_id 跳过重复挂载、失败不回滚，但同样落关联；
- 升级时从历史挂载索引补齐唯一 subject 的文件归属，原身份继续下载与重新挂载；跨身份
  歧义不授权，已有上传记录不覆盖，无索引证据的旧文件需重新上传。迁移不读取或落库事件正文；
- 上传后文件要先过扫描（实测 `checking → available` 约 15~20s）才可绑定；客户端经
  `files.status`（`GET /api/kit/files/:fileId`）在上传后轮询到 `available` 再发送，
  附件卡在扫描期间显示「处理中」并禁发；轮询遇到审核终态（provider 状态枚举
  `rejected` / `type_rejected`）立即把该附件转为失败卡；服务端发送前的扫描闸门
  （有界等待 → 可重试 409）保留为兜底；
- 上传前置拦截（protocol `uploadTypeRejectionReason` / `uploadSizeRejectionReason`，
  服务端与前端同一份文案与常量）：黑名单扩展名（实测 `.mjs` 被 provider 415 拒绝）在
  服务端返回 400 `invalid_request`，前端不发请求直接按失败卡展示；上传文件大小上限
  `KIT_UPLOAD_MAX_BYTES`（默认 20 MiB，protocol `UPLOAD_MAX_BYTES`，provider 合同上限
  50MB），业务校验超限返回 400；multipart 请求体总大小超过该上限加 4096 字节时，由入口
  中间件返回 413。下载统一走 `GET /api/kit/files/:fileId/download` 服务端代理，屏蔽
  预签名 URL 过期问题。

调试附件使用 `/api/admin/debug/files`，只可挂载到同管理员的新调试会话。产物下载经
对应调试文件端点并校验真实会话历史；不向体验接口共享文件归属。

## 技能 token（skills 载荷与消息正文语法）

「/ 选择技能」的消息正文语法（见 [ADR-0016](./adr/0016-skill-inline-token.md)；
纯函数冻结在 protocol `skill-directive.ts`）：

```
POST /api/kit/sessions/:id/messages       body { text, skills?: ["name", …], … }
```

- **两个形态**：输入侧 `/name` 标记（`/` + 技能名 + 一个分隔空格）由 Sender 在光标处插入，
  是**原子整体**——光标落在标记内或紧随其后时退格一次整体删除（含其后分隔空格），选区与
  标记相交时删除范围扩展到完整标记；协议侧 `[使用 Skill:name]` token 由服务端转换而来，
  随事件回显、即气泡正文的一部分。
- **skills 载荷是授权名单**：可选 `skills?: string[]` 从文本 token 派生（`skillInputTokens`
  按首现顺序去重），与 `text` 并列发送。服务端（体验与管理员调试、mock 与 live 共用的
  发送服务层）只转换名单内技能名的输入标记（`composeSkillDirective`），未授权名与手打的
  未知 `/foo` 原样保留；无技能时省略字段。
- **compose 边界规则**：标记前须是行首或空白、后须紧跟空白或行尾；`asd/name`、`/name,b`
  （紧跟标点）、路径片段不转换。
- **气泡还原**：`parseSkillDirective(text, knownSkills)` 按已知技能名精确匹配切分协议
  token，在原位穿插渲染 chip；未知名的 token（历史会话、第三方客户端产生）按原文显示，
  名单缺失时整段纯文本。正文里手打的未知 `/foo` 不受影响。
- mock 与 live gateway 走同一转换路径；SDK 原生支持 skills 后只需替换这一处 compose
  调用（组件层 API 不动）。
- live 验证待探针：含 token 的任务是否触发技能 function_call（P1）、无 token 对照（P2）、
  事件 metadata 回显保留（P3），见 ADR-0016 后果节。

**MCP 意图标记（`@name`）**：MCP 服务还有一组输入侧标记 `@name `（冻结在 protocol
`mcp-directive.ts`，边界规则与技能标记一致），由 Sender 的 `mcpServers` 投影成 chip。
它是纯输入侧的意图提示：发送后保留在正文里、**不转换**协议 token、不派生载荷；模型自主
决定是否调用。气泡回显由调用方提供名单（Chat / MessageList 的 `mcpServers`，2026-12-03
起）：已知名的 `@name ` 按输入标记原位穿插还原同款 chip，未知名与名单缺失按原文显示；
名单是展示信息不是授权转换，与技能的载荷授权名单不同。见 ADR-0016 的「扩展：MCP 意图标记」。

## 版本协商

本节只适用于 Kit Server；自建后端通过调用方的协议版本合同管理，不自动发送 Kit 版本头。

`GET /api/config` 返回 `protocolVersion: "3.0.0"`。员工端、Console、Server 与 Kit SDK 同步升级。
客户端校验主版本并在发送、流订阅、审批请求携带 `x-kit-protocol-version: 3.0.0`；
服务端拒绝缺失或主版本不匹配的请求（409），不会静默降级成语义不同的旧流。

## 上游恢复能力边界

以下为默认 Kit Server 使用 SDK 网络接口时的边界，原始流自建后端遵循上文 ChatProvider 合同。

Kit Gateway 关闭上游 SDK 自动重连，断流时由 Kit 发送可恢复流错误并关闭订阅。
客户端再建立订阅并走独立历史分页，服务端在提交前等待上游连接与业务状态校验。
恢复仅重试读取和订阅。

SDK 恢复时避免把无分片水位的 in_progress 历史与新 delta 直接相加；中间文本可能暂时被
当前连接的局部快照替换，最终以 completed 全量快照收敛，不承诺断流期间逐字无损连续。

## Session 月度限额

- 本地成员的 experience 会话按 UTC 月、输入加输出 Token 和 `active_seconds` 分别计量。
  不加缓存 Token，不使用会话存在时长。任一启用指标达到上限返回 403 `quota_exceeded`；
  启用指标缺失、倒退或查询失败返回 409 `conflict`，`details.usage_unavailable=true`，可重试。
- 服务端检查位于 ready、归属、待审批与删除保护之后，Gateway 新消费之前；默认与个人配置
  均由服务端裁决。只对真实本地成员启用，管理员调试、匿名与外部 JWT 不加入此账本。
- 累计值首次成功采集只建立基线；后续差值按该轮受理时的 UTC 月记录，跨月轮次归开始月。
  旧累计值不回填到当月。查询时间不是实际消费时间，Provider 延迟上报的差值可能归入后续
  受理月，因此不是精确月账单。限额只拦截后续发送与允许审批，不自动截断已经运行的一轮。
- 迁移 `038_usage_entry_identity` 将模版限额账本切换到 `catalog_entry_id`。旧月账和日账按
  原 slug 完整保留在 `kit_usage_limit_agent_months_legacy` 与 `kit_usage_limit_agent_days_legacy`。
  每个 slug 仅在目录条目唯一、至少存在一个历史会话、所有已知会话一致归属该条目，且每笔账期都在
  最早已知会话所在的 UTC 月或日及其之后时，将对应旧账计入条目限额和逐日趋势。其余旧账供核对。
  成员独立账本继续按原月、日计量。
- 跨月待审批继续检查该轮开始月的用量。已结算旧月会话的查询失败不阻塞其他会话的新月
  发送，但重新使用该会话前仍须取得启用指标的有效基线。受理时指标无法计量会保留该月未知
  标记，后续第一次读到累计值不能把此前消费伪装成零或确定的当月值。
- 发送前仅同步采集目标基线；启用限额时再采集受理月相关会话及尚未确认结束的请求。
  不限量发送不等待无关历史会话；读取成员用量仍可全量采集。采集期间政策收紧时，补齐新
  政策需要的会话后重新检查，不能沿用旧的不限量判断放行。
- 有限额时，前一轮未确认结束不得并发发起新一轮。已受理请求的相同 `client_message_id`
  返回此前结果，内容不同则 409；网络失败等不确定发送持久化为未知结果，不盲目重复发送。
  重启不会清除保护；用户可查看会话并通过原有确认删除流程收尾。只存请求指纹、事件 ID、
  主会话状态标识和数值基线，不存事件正文或消息文本。
- 已删除会话通过本地记录确认终态，下次发送前结清其旧请求。会话提前从 Provider 消失时，
  使用本地快照和限额账本的最近有效计数。仍可确认的增量按原规则计入成员及模版账本，
  缺失的最后用量无法补计，已记录的未知标记继续生效。
- Provider 明确拒绝的发送不属于未知结果：撤销该次请求占位及准入时修改的月份/未知标记，
  保留准入前已采集的真实消耗，允许用户重试且不阻塞其他会话。超时、断网和无法证明未受理
  的错误仍保留原保护，不自动重发；明确拒绝的错误也必须脱敏。
- 完成判断要求本轮受理的事件 ID 已可见，并有新的主会话结束状态摘要，或同一缓冲世代中
  晚于本轮回显的主状态变更。同 ID 快照的首次数组位置、`created_at` 或重建缓冲后的新序号
  不能替代更新证据。跨轮完全复用状态 ID 和摘要且缺少变更证据时保持待确认；子线程 idle
  和 `requires_action` 不能证明主会话已完成。
- 被拒绝的草稿和附件保留；重新检查必须确认全部启用指标可用且未超限才能恢复 Composer，
  查询失败或返回 null 不能解禁。成员额度读取失败不得退回 Credits 页面。

## Credits 用量（兼容口径）

以下是旧匿名与外部 JWT 身份的 Credits 计量口径。当前两种登录都关联到本地成员，继续记录 Turn 运营索引，但不受 Credits 上限控制，
其体验页展示 Session 月度限额；兼容 `/api/kit/quota` 返回不限量标记，不能代替新限额查询。

- **1 个 Turn = 1 Credit**。扣减只发生在服务端接受 `sessions.messages.send` 的那一刻
  （rate-limit、订阅就绪及工具审批校验之后、gateway 发送之前）；前置校验拒绝
  （如待审批的 409 `conflict`、超限的 403 `quota_exceeded`）不写账本。
- **幂等**：`usage_turns` 的唯一性约束覆盖 `(session_id, client_message_id)`
  （`client_message_id` 非空时）。同 id 重放不重复扣费，也不会因额度已耗尽而误拒已受理的 turn。
- **不退费**：send 受理后 provider 侧失败（5xx/中断）v1 不退还 Credit；账本是审计依据。
- **限额解析**：`limit = override ?? policy`（`-1` = 不限量），`remaining = limit + Σ当月 packs − used`。
  月/日键为 **UTC**（`YYYY-MM` / `YYYY-MM-DD`）；`reset_at` = 次月 1 日 UTC；pack 仅其 `month` 内有效。
- **闸门关系**：配额操作（policy/override/pack/review）不是 IaC 破坏性动作，不走 plan→confirm
  闸门；但每一次写都进 `kit_audit`。与按 subject 的令牌桶限流（429 `rate_limited`）正交共存。
- 账本只存 turn 计数索引（subject/agent/session/day/month），**不存事件正文与消息文本**。
