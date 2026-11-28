# Media lane v1（候选，尚未完成运行时互通验收）

本扩展只承载已授权 WebSocket 的可过期媒体消息；yamux 仍是唯一应用会话
多路复用。主 DataChannel、HTTP、文件和输入保持可靠有序。Connector 不解析
RustDesk protobuf 或编码参考帧。

## 协商与授权

新客户端仅在主通道 DCEP protocol 增加 `+media1` 请求能力，label 保持旧值。
未声明能力的旧端不打开额外通道。新 Native 在已批准、已接受的 RTC 载体上
主动建立可靠有序 `raccess.media-cap.v1` 通道并发送 hello；客户端不能仅凭
Backend 声称支持就创建未知 DataChannel。旧端兼容及 DCEP 回调仍须实际验证。

所有业务流仍先经过 grant bind、完整 HTTP 资源授权、Backend 业务认证和
动态租期检查。只有 Backend 明确接受 `raccess.media-ws.v1` WebSocket
subprotocol 后才注册媒体流。每流使用独立的 SCTP 通道，不建立另一套应用
多路复用：critical 可靠无序，normal 无序且 maxPacketLifeTime 为 200 ms。
绑定必须匹配同一 Peer、Viewer/设备/目标/资源路径/代次及一次性随机 nonce。
nonce 不进入 URL 或日志；拒绝跨 Peer/代次重放。撤销和切路取消全部关联媒体任务。

## 控制消息

UTF-8 JSON，最多 1024 字节，精确字段、重复键拒绝。数值按 JSON 数字语义
接受有限的非负整数，最大 u32；例如 1.0 与 1e0 等同 1。peer/nonce 为
32 位小写十六进制且不能全零。profile 常量为 fragmentBytes=4096、
frameBytes=33554432、flows=4、ttlMs=200。

- hello：`kind,v,peer,fragmentBytes,frameBytes,flows,ttlMs`。
- ready（可靠 WebSocket 初始响应）：`kind,v,peer,flow,nonce`。
- bind（能力通道客户端确认）：`kind,v,peer,flow,nonce`。
- frame（Native 在首片提交后可靠声明）：`kind,v,peer,flow,epoch,message,total,flags`。
  message 为无前导零的正 u64 十进制字符串，total/flags 与分片一致。声明使
  接收端即使丢失最后一条消息的全部分片也能发现缺帧，不能只依靠后续消息。

v=1，flow 为 1..4294967295。hello 只是能力声明，不授予资源访问。

## Backend envelope

Backend 的单条完整 binary WebSocket 消息内容：`YMW1 | flags:u8 |
reserved:3=0 | epoch:u32be | createdAtMs:u64be | opaque payload`，共 20 字节头。
flags=0 表示普通视频，1 表示关键可靠消息，3 表示可靠且取代旧 epoch 的起点；
这些消息 epoch>0、createdAtMs>0。flags=4 表示继续走原可靠字节载体的控制/
音频/光标消息，epoch=0、createdAtMs=0。不允许其他值。

Backend 必须发送 FIN=1、无扩展、无掩码的单条 WS 帧；不允许 fragment/continuation。
非二进制业务控制可使用最多 1024 字节的 UTF-8 text 帧，沿原可靠流转发；
ping/pong/close 也保持 RFC6455 控制帧约束及可靠转发。它们不进入媒体重组。
媒体接收端重组的是原始 WS 帧（含原 WS 头和 envelope），完成后验证并交给
上层 opaque payload。原可靠流上的控制数据不与独立媒体字节混入同一个 WS
解析器；不能把两个有独立顺序的字节载体混写给现有 parser。

## 媒体分片

大端，固定 32 字节头：`YDM1 | flow:u32 | epoch:u32 | message:u64 |
total:u32 | offset:u32 | flags:u8 | reserved:3=0 | data`。
flow、epoch、message 均非零；message 为 u64，JS 必须保留 BigInt。
total=1..33554432；data=1..4096 字节；offset+data.length<=total；
flags 只允许 0、1、3，且必须匹配所在通道的可靠性类别。

分片大小允许变化以复用现有 SID 速率桶，offset 不强制 4096 对齐。重叠但
内容不一致的分片拒绝；重复片不得重复交付。每条流的重组区间数、消息数与
聚合内存必须有硬界。新的 reset epoch 清理旧代次，不完整的消息不交给解码器。
关键起点可越过旧消息；同 epoch 保序，缺失普通消息通知应用并等待新的起点。

中继限速继续计量实际转发的 Backend WS 字节，所有媒体载荷共用原 SID
方向桶；新增媒体分片头如 yamux/DTLS/SCTP 头一样属于传输封装，不开第二个
桶。发送失败未提交的额度退款；直连豁免只能来自 Native 实际候选对判定。
createdAtMs 只是同设备上的过期提示，不能延长授权租期或 Native 单调时钟
上的最长等待；关键消息仍需结合进展处理，不能以固定总时长误丢大关键帧。

以上为待互通验证的候选契约。`media-lane-v1-vectors.json` 绑定两端基础编解码
正反向量；通过它不等于已实现授权桥接或 144 FPS/丢包验收。
