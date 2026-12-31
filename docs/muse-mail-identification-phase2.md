# Muse 邮件识别字段研究（第二阶段）

本说明只记录数据库结构和源码定义。检查使用 SQLite 只读连接，只读取 `sqlite_master`、表列和索引定义；没有读取邮件行、邮件正文、附件名、账号地址或其他真实邮件内容。

## 本地邮件结构

`Message` 是单封邮件记录。关键列包括 `id`、`accountId`、`data`、`headerMessageId`、`gMsgId`、`gThrId`、`subject`、`date`、`replyToHeaderMessageId` 和 `threadId`。`from`、`to`、`cc`、`bcc`、`replyTo`、`files` 及额外头字段保存在 `data` JSON 中。

| 特征 | 本地来源 | 精度与限制 |
| --- | --- | --- |
| 原始 Message-ID | `Message.headerMessageId`；源码 JSON 键 `hMsgId` | 可为空或缺失，缺失时同步器写入占位值 `no-header-message-id`。转发副本可能带新的 Message-ID。 |
| 发件人、收件人 | `Message.data` 中的 `from`、`to`、`cc`、`bcc`、`replyTo` | 以解析后的联系人对象保存；收件邮件的 Bcc 通常无法从服务器端副本获得。 |
| 发送时间 | `Message.date` | 取原始 Date 头；没有 Date 时回退到 IMAP 接收时间。同步源码使用 `time_t`，当前精度为整秒，SQLite 列为 `DATETIME`。 |
| 主题 | `Message.subject` | 单封 Message 级字段；不要用 Thread 的聚合主题替代。 |
| 正文 | `MessageBody.value`，以 Message ID 关联；模型通过显式 include 读取 | 这是客户端呈现的 HTML 或纯文本正文，不保证是原始 MIME 字节；正文可能尚未下载。可在本地派生规范化正文指纹，但不应把正文内容放进业务 JSON。 |
| 附件 | `Message.data.files` 中的 File 模型，File 行有 `filename`；File JSON 有 `size`、`contentType`、`contentId`、`messageId` | `size` 是附件字节数。附件内容保存在本地文件存储，不应把 `File.id` 当作跨系统标识。 |
| In-Reply-To | `Message.replyToHeaderMessageId`；源码 JSON 键 `rthMsgId` | 当前字段保存解析结果中的一个父 Message-ID。 |
| References | `ThreadReference(accountId, headerMessageId, threadId)` | 此表是线程聚合索引，不保留某封 Message 原始 References 列表的顺序或逐封归属；只能作为线程关系线索。 |
| 本地 Message ID | `Message.id` | 账户内的本地标识，不是跨系统 ID。可作为 Muse Mail ID 到本地邮件的最终映射目标。 |
| IMAP 文件夹副本 | `MessageFolder(messageId, folderId, remoteUID, ...)` | `remoteUID` 属于具体文件夹，移动、UIDVALIDITY 重建后可能变化；不要当作邮件身份。 |
| 线程 | `Message.threadId`、`Thread.id` | Mailspring 的会话聚合标识，不代表单封邮件。不能把整个线程作为虚拟目录归属目标。 |

## 本地 ID 稳定性

当前同步源码用哈希生成本地 Message ID。常见邮件的哈希输入包括账户 ID、时间戳、主题、按地址排序的收件人以及 Message-ID；有日期时通常不包含 IMAP 文件夹路径，因此同一账户内移动文件夹通常保留本地 ID。账户 ID 不同则不能假设 ID 相同。

如果邮件缺少可用时间，算法回退到文件夹路径和 IMAP UID；邮件移动或 UIDVALIDITY 重建可能令本地 ID 改变。旧身份的历史邮件还有兼容旧算法的路径。因此 Muse 可保存 `localMessageId` 快速查询，但长期映射最好同时保留可重新匹配的邮件特征，并在本地 ID 不存在时回到待匹配状态。

`gMsgId` 和 `gThrId` 是同步引擎兼容 Gmail 的字段，不适合 BossMail 原始邮件与 Gmail 转发副本的通用匹配。`Thread.id`、`MessageFolder.remoteUID` 也不适合作为跨系统身份。

## 匹配建议

1. 对保留下来的 RFC Message-ID 做规范化后精确匹配；它是强证据，但转发链路改变它时不能据此判定不匹配。
2. 组合原始 From、To/Cc、Date（整秒并允许合理时区/传输偏差）、规范化主题、In-Reply-To/References、附件名与大小缩小候选范围。
3. 正文或附件内容指纹只作为补充特征。正文在本地可能未下载或 HTML 表现不同；附件可增加内容摘要，但不要输出原始内容。
4. 只有候选唯一且综合证据足够时才建立 `MuseMailId -> Message.id`。零个候选标为未匹配；多个近似候选标为歧义并保留待处理状态，不强制选择。
5. 一封 Message 可在 `MessageFolder` 下有多个真实文件夹副本；映射目标仍是单封 `Message.id`。虚拟目录归属只使用这个本地 ID 集合，不使用其挂载位置或 `threadId` 过滤。

本地查询可按 `Message.id`、`headerMessageId`、`date`、`subject` 和 `accountId` 查询 Message。需要正文时显式 include `Message.attributes.body`；附件元数据从 Message 的 File 关联读取。匹配成功后，`Message.id` 到 Thread ID 的本地查询可用于找到原生线程列表行，列表数据和阅读窗仍须只显示映射到的 Message ID。

## 目录 JSON 原型

目前实现读取 `%APPDATA%\Muse Workbench\muse\virtual-folders.json`。这是模拟数据原型，不是正式 Muse 协议：

```json
{
  "virtualRoots": [
    {
      "id": "stable-directory-id",
      "name": "Muse supplied name",
      "accountId": "optional-local-account-id",
      "realFolderId": "local-folder-id",
      "realFolderPath": "optional-folder-path-fallback",
      "museMailIds": ["muse-mail-id"],
      "children": []
    }
  ],
  "mailMappings": [
    { "museMailId": "muse-mail-id", "localMessageId": "local-message-id" }
  ]
}
```

当前约定中，挂载字段仅决定树显示在哪个真实目录之下；每个节点的 `museMailIds` 在账户本地邮件库全局解析。重复引用允许，缺失或多目标映射不显示为邮件并带待复核状态。正式协议可在双方确认后补充 `schemaVersion`、映射状态/原因以及重新匹配所需的候选指纹；客户端目前不会将业务数据回写给 Muse。
