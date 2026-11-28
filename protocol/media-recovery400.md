# Media recovery400 配置（实验，尚未通过完整验收）

这是媒体 v1 的显式传输配置扩展，不改历史 v1 契约、文件或二进制布局。
旧的 `+media1`、200 ms 生命周期及其校验保持原样。新配置尚不默认启用。

客户端通过 `connectRTC` 的 `mediaRecoveryProfile: 'recovery400'` 选择配置，
主 DataChannel 的 label 仍为 `raccess.data.v2` 或 `raccess.resume.v1`，
DCEP protocol 为该 label 加 `+media1.recovery400`。Native 只对精确匹配的
请求开通；不根据 Backend 数据、hello 参数或通道名称猜测升级。

能力通道的 label/protocol 为 `raccess.media-cap.v1.recovery400`，可靠有序。
媒体通道的 protocol 分别为 `raccess.media-critical.v1.recovery400` 和
`raccess.media-normal.v1.recovery400`，label 为 protocol 加 `:<flow>`。
critical 仍可靠无序，normal 无序且 maxPacketLifeTime 必须为 400 ms；
不得设置 maxRetransmits。跨配置替换通道或 hello 必须拒绝。

控制消息继续用 v=1 的字段和语义，唯独本配置 hello 的 ttlMs 固定为400。
普通消息接收端无进展等待至少600 ms、最多800 ms；可靠消息仍为800 ms。
重复片不延长等待，内存、消息、范围预算及新 epoch 的重置规则不变。
YDM1、YMW1、WebSocket subprotocol 仍是原 v1，Bridge 不解析编码内容。
SID、grant、nonce、代次、租期、共享速率桶、Native 直连豁免均不变。

原生和浏览器必须共同通过新增正反向量与通道绑定测试。旧端未响应新能力时
只保留已有可靠业务载体，不在同一 peer 上擅自改为旧媒体配置；失败应正常
显露在诊断中。任何关闭/切路/撤销不得重放业务写操作。

验收须对照200 ms配置，覆盖健康TURN长测、5 Mbps骤降/恢复、随机/突发
丢包、双向延迟、控制长尾和共享限额，记录积压、FPS、缺口与恢复。400 ms
有机会覆盖首次200 ms重传，但不保证多次丢失恢复，也不替代参考链/LTR工作。
