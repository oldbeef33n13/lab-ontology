# 组合式指标能力

入口位于 lab-ontology 子仓。使用 Node.js 26、相邻的 `../dari` 源码工作区及其 npm 依赖。模型默认读取 `dist/ic-model.wasm`。需要包含 `capability.solve` 的新模型，旧制品需重新构建。在具备 Telora 和 just 的环境下，可用独立路径构建并运行验收。

```bash
mkdir -p "$HOME/.cache/tmp"
export IC_MODEL="$(mktemp -d "$HOME/.cache/tmp/ontology-XXXXXXXX")/ic-model.wasm"
just build "$IC_MODEL"
just test-capability-contract
just test-capabilities
```

## P11 台账关系

使用包含 `capability.inventory` 的新模型。执行 `echo '{"method":"inventory"}' | just capabilities` 可查看参与台账发现的数据集、角色和业务名称。可查询路径还需经过宿主的方向、身份、租户和编译检查。

在已有关系、身份和作用域的台账类型上引入 `use ontology::capability;`，添加 `@capability::inventory("part", "服务器风扇")` 即可把该类型作为部件候选。设备用 owner，站点用 site，租户用 scope。只有唯一的站点和租户角色、完整单键身份以及各节点的安全租户关系才能支持这类查询。模型发布后通过插件 discover.inventory 核对设备、部件、路径和可选的观测。

## P6 观测候选

在上面的构建环境执行 `echo '{"method":"catalog"}' | just capabilities` 可查看本体生成的候选，包含站点、租户、时钟、主体、单位与公开目标。候选还要经宿主分别验证权重、汇总和明细。使用插件时以当前工作区 `dari_capability` 的 discover 结果为准。

## P2 各站点设备在线率

在子仓根目录执行以下命令。第一条生成并检查 DARI，第二条检查两跳路径，第三条直接查看模型内的自动组合结果。

```bash
echo '{"goal":"online_rate","tenant":"T1"}' | just capabilities
echo '{"goal":"count","population":"port","tenant":"T1"}' | just capabilities
echo '{"method":"solve","dataset":"ic::AbstractDevice::ALL","group":"site","scope":"tenant","field":"unified_status","kind":"share","matches":["Normal","Alarm"]}' | just capabilities
```

当前台账在线率为正常或告警的设备数除以本站点全部设备数。离线、未上线和空状态仅计入分母。站点没有设备时显示两个零计数和空比率。站点按 ID 区分。跨域用资源类别与设备 ID 共同识别，项目和父子网匹配同一站点只计一次，匹配两个不同站点时各计一次。没有站点归属的设备不参与。IC 未发布协作设备的站点映射，计划在 `route[].absent` 中标记。

| 请求字段 | 可选值 |
|---|---|
| goal | `online_rate`、`online_count`、`count` |
| population | 默认 `all` 全量设备（兼容旧称六域设备，FC 交换机现归入存储域），另有 `managed`、`network`、`server`、`storage`，端口 `port` 仅适用计数 |
| online | 默认 `normal_alarm`，显式 `normal` 仅计正常 |
| denominator | 默认 `all`，在线率可选 `registered`，仅包含正常、告警和离线 |
| tenant | 由宿主按授权绑定的租户 ID |

[求解器](../../ontology/src/goal.telora)从模型读取身份、枚举值与关系，按层搜索正向单值路径，最深三跳，每层最多 128 条候选。等长多解返回歧义。按 `count`、`matching`、`share` 目标选择所需依赖并共享身份集合。计划摘要 `proof` 用来核对重新求解的一致性，权限由宿主另行校验。

在下方宿主示例创建的 api 上调用 `api.run({goal:'online_rate',tenant:'T1'})` 即可读取 `rows`。比率原值为 0 至 1 或 null。[执行器](grouped.mjs)在同一 SQLite 快照中读取每页 110 行，超过 100 页预算时拒绝返回部分结果。源、沿途实体和站点均要属于当前租户。相同身份在同一站点的判定相互矛盾时拒绝返回结果。该表格使用汇总权限，不提供趋势图下钻。

## 趋势发现和编译

在子仓根目录执行以下命令。两条命令均不访问业务库。

```bash
echo '{"discover":"device_kpi"}' | just capabilities
echo '{"metric":"cpu_usage","tenant":"T1","zone":"Asia/Shanghai","attribution":"recorded-project","weight":"sample","days":7}' | just capabilities
```

第一条返回数据集的粒度、角色、受权成员、关系和指标。静态知识图谱在 `datasets/device_kpi#fields/cpu_usage` 的 `observation` 中公开主统计、可选统计和结果类型。Telora 构建期从已准备的本体、类型和查询配置提取事实。模型声明是契约，推导不扫描业务库验证每条记录是否符合契约。

第二条返回 `source`、`evidence`、`interaction` 和 `preflight`。生成器覆盖网络设备 CPU 与内存的按日趋势和分站点日趋势。按单个租户内的 KPI 项目站点 ID 分组，不推断设备当前站点或迁移历史。时间窗口采用指定时区下最近 1 至 31 个完整自然日，默认 7 天，左闭右开。未采样的日子不补零。

| 参数 | 取值 |
|---|---|
| metric | `cpu_usage` 或 `mem_usage` |
| tenant | 宿主确定的租户标识，仅限 ASCII 字母、数字、下划线、点和连字符 |
| zone | 由运行环境和 DARI 支持的时区 |
| recipe | 默认 `site_daily` 生成站点日趋势，`daily` 生成单租户全网日趋势 |
| attribution | `site_daily` 指定 `recorded-project`，`daily` 省略 |
| policy | 可选的租户默认权重，取值与 weight 相同，显式 weight 优先 |
| weight | `sample` 表示有效采样等权，`subject` 表示站点日内有有效采样的设备等权 |
| drillDown | 默认 `auto`，可用 `off` 在生成的 `interaction!` 声明中关闭设备下钻 |

没有权重或默认策略，或站点组合缺少归属时返回 `Ambiguous`。前提不成立时返回 `Blocked`。汇总通过编译时返回 `Proven`，下钻另行判定。具备贡献者来源且交互预检通过时，下钻为 `Conditional`。图点通过运行检查后才能获得明细。直接项目引用依靠 DARI 的自动下钻推导。无法证明主体身份时，采样平均稿件显式关闭下钻，设备等权计划被阻断。

## 接入宿主

在服务端使用 [runtime.mjs](runtime.mjs)。宿主传入只读 SQLite 数据库路径、可信的同步授权函数和可比较的快照版本函数。授权函数接收操作和租户，只有严格返回 true 才放行。版本应在任一关联数据变更后改变，或指向不可变快照。若无法提供版本，可仅启用汇总。点击前后会重验权限与版本，设备查询还会复算计数与均值。复算本身无法识别均值和计数相同的成员替换。

```js
import { openCapabilities } from './scripts/capabilities/runtime.mjs';

export async function inspectPoint({ model, database, authorize, snapshot }, request, now, index) {
  const api = await openCapabilities({ model, database, authorize, snapshot });
  try {
    const result = api.run(request, now);
    if (result.status !== 'Proven') return result;
    const detail = result.selectable[index] ? result.select(index) : undefined;
    return { rows: result.rows, detail };
  } finally {
    await api.close();
  }
}
```

`now` 为 Unix 毫秒。交互式宿主应在回答会话内保留原始结果和 `select` 闭包，直到关闭回答时再释放连接。仅把可展示行、可选状态和已授权明细传至客户端。客户端选择原图点序号，不能替换查询、租户、时间窗或站点。达到 500 个趋势分组时拒绝声称结果完整。明细超过 DARI 单页容量时拒绝交付部分列表。

## 模型服务

[平台规则](../../ontology/src/capability.telora)使用 [IC 本体注册的组合](../../icloud_model/src/lib.telora)。[Node 适配器](../../ontology/tools/capability.mjs)的 `request(method, input)` 与 CLI 共用五个方法。直接调用 Wasm 时使用 `ontology/model`，内部请求为 `{method: "capability." + method, input}`。适配器补齐 Request 中省略的空字符串、空数组与 false，并将发现结果附上展示元数据。

| 方法 | 输入要点 | 结果 |
|---|---|---|
| discover | dataset | 时钟、粒度、主体、成员、相邻关系和组合 |
| derive | dataset、metric、steps | 从观测开始按顺序应用操作，保留首次失败前后的证据 |
| compose | dataset、metric、recipe、weight 或 policy | 实例化组合及分组步骤，返回可追溯性 |
| verify | 在组合或原子步骤上追加 expected、weight 和可选 trace | 重新推导并核对输出键、权重和贡献者条件。指定组合和步骤时，两者必须一致 |
| explain | 组合或原子步骤 | 返回模型事实、指标、权重来源和逐步结果 |

```bash
echo '{"method":"derive","dataset":"device_kpi","metric":"cpu_usage","steps":[{"op":"Identify","field":"res_id"},{"op":"Mean","field":"sample","keys":["raw_project_id"]}]}' | just capabilities
echo '{"method":"compose","dataset":"device_kpi","metric":"cpu_usage","recipe":"daily","policy":"subject"}' | just capabilities
echo '{"method":"verify","dataset":"device_kpi","metric":"cpu_usage","recipe":"site_daily","weight":"sample","expected":["day","raw_project_id"],"trace":true}' | just capabilities
echo '{"method":"explain","dataset":"device_kpi","metric":"cpu_usage","recipe":"site_daily","weight":"subject"}' | just capabilities
```

调用方指定数据集和观测，随后可使用以下步骤。原子步骤最多 64 个。服务证明的是计划结构，实际过滤值、时区、查询结果和授权分别由 DARI 编译和宿主运行时验证。

| op | field | keys 和 reverse |
|---|---|---|
| Filter | 可过滤的原始字段 | 过滤值在宿主绑定 |
| Day | 观测时钟 | 增加 day |
| Identify | 主体引用 | 要求非空单值身份 |
| Reference | 引用字段 | keys 为目标实体名组成的单元素数组 |
| Navigate | 关系 ID | reverse 表示反向，可能展开后阻断均值 |
| Project | 省略 | keys 为保留字段 |
| Mean | sample 或 subject | keys 为分组字段，主体等权要求前一步恰好多出主体键 |
| DropLineage | 省略 | 删除来源与主体证据 |

[IC 绑定](ic.mjs)将模型生成的 Mean 步骤翻译为 DARI，交由编译器核对分组键与交互目标。当前组合声明覆盖单租户、可选单值站点引用和日平均，其他统计口径和任意关系路径尚无 DARI 生成器。CLI 与运行接口是本地集成入口。上线时宿主需要显式注册接口并提供授权和快照。

## 站点汇总的贡献者

`openCapabilities` 接收 `authorize(operation, tenant)` 和 `snapshot()`。调用 `run({goal:"online_rate", tenant:"T1"})` 后，`selectable[i]` 是第 i 行可选择的列名。调用 `select(i, "rate")` 或 `select(i, "total")` 获取分母设备，调用 `select(i, "online")` 获取在线设备。返回设备身份与运行证据。只有 aggregate 和 detail 均获授权且快照未变化时才能访问。宿主应在数据或权限发生变化时更新版本。

## 跨指标规划

`alarm_rate` 按当前告警状态统计设备占比。传入 `{goal:"port_in_mean", tenant:"T1", days:7, zone:"Asia/Shanghai", weight:"sample"}` 和分析时刻 epochMillis，可查询按站点与完整自然日分组的端口流入利用率。流出使用 `port_out_mean`，网络设备使用 `cpu_mean` 或 `memory_mean`。可选 `weight:"subject"` 表示有效主体等权。运行结果的 `select(i,"reading")` 返回 subjects 和运行证据，主体包含种类、ID、均值及有效采样数。读取前后均检查明细权限和快照，复算不一致时阻断。旧的 CPU 趋势接口继续可用。
