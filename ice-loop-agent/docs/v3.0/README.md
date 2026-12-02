# v3 工作台优先：文档索引（2026-11-08）

v3 的方向与范围见 [开发报告](../上线准备/工作台优先转向-开发报告-2026-11-05.md)、[产品架构评审](../上线准备/工作台优先转向-产品架构评审与实施建议-2026-11-05.md)、[可插拔技能系统方案](../上线准备/可插拔技能系统-产品与迁移方案-2026-11-05.md)。逐项验收步骤在[本地验收清单](本地验收清单.md)，关键取舍记在 [DECISIONS](DECISIONS.md)。

## 迭代记录

| 版本 | 内容 | 验收清单 |
|---|---|---|
| P0 / P1 / P2 | [实施记录-P0](实施记录-P0.md) · [P1](实施记录-P1.md) · [P2](实施记录-P2.md) · [联调验收与修复](联调验收与修复-2026-11-05.md) | §1–§9 |
| v3.1 / v3.3 | [助手提问框](v3.1-助手提问框.md) · [提问框修复](v3.3-提问框修复.md) | — |
| v3.2 | [编辑器对齐公众号](v3.2-编辑器对齐公众号.md) | — |
| v3.4 | [文章内助手：局部修改提案与参考稿](v3.4-文章内助手.md) | §10 |
| v3.5 | [模型快速设置](v3.5-模型快速设置.md) | §10 |
| v3.6 | [起草方式与两版对照](v3.6-起草方式与两版对照.md) | §10 |
| v3.7 | [图片裁切压缩与 Word 导入](v3.7-图片与DOCX导入.md) | §11 |
| v3.8 | [左栏卡片、排版主题与组件](v3.8-左栏卡片、主题与组件.md) | §12 |
| v3.9 | [批量整理、发布日历、建议管理、素材标签](v3.9-运营：批量整理、日历、建议与素材.md) | §13 |
| v3.10 | [长图切片与 SVG](v3.10-长图切片与SVG.md) | §14 |
| v3.11 | [讨论后写初稿；异步边界](v3.11-讨论后写初稿与异步边界.md) | — |
| v3.12 | [微信兼容测试稿与性能样本](v3.12-兼容测试与性能样本.md) | §15–§16 |
| v3.13 | [作者试用记录](v3.13-作者试用记录.md) | §17 |
| v3.14 | [文章删除与回收站](v3.14-文章删除与回收站.md) | §18 |
| v3.15 | [技能导入导出与版本历史](v3.15-技能导入导出与版本历史.md) | §19 |
| v3.16 | [技能组合与作用域](v3.16-技能组合与作用域.md) | §20 |
| v3.17 | [会话技能](v3.17-会话技能.md) | §21 |
| v3.18 | [整体优化](v3.18-整体优化.md) | §22 |
| v3.19 | [技能参考资料与示例](v3.19-技能参考资料与示例.md) | §23 |
| v3.20 | [技能冲突检查](v3.20-技能冲突检查.md) | §24 |
| v3.21 | [导出边界与实测汇总](v3.21-导出边界与实测汇总.md) · [实测记录表](实测记录-2026-11.md) | §25 |
| v3.22 | [同步到公众号草稿箱](v3.22-同步到公众号草稿箱.md) | §26 |
| v3.23 | [留言设置与封面裁切](v3.23-留言设置与封面裁切.md) | §27 |
| v3.24 | [多图文草稿](v3.24-多图文草稿.md) | §28 |
| v3.25 | [编辑器里的多图文状态与发布授权草案](v3.25-多图文状态与发布授权草案.md) | §29 |
| v3.26 | [编辑器优化与封面裁切保存修复](v3.26-编辑器优化.md) · **[后续迭代规划](后续迭代规划-2026-11-08.md)** | §30 |
| v3.27 | [整体检查与优化](v3.27-整体检查与优化.md) | §31 |
| v3.28 | [整体复验与同步可靠性](v3.28-整体复验与同步可靠性.md)：真实库编辑器/布局复验、异常回执对账、回读失败保护 | §33 |
| v3.35 | [抖音 H5 投稿交接](v3.35-抖音H5投稿交接.md) | 离线契约与桌面复验见专题 |
| v3.36 | [图文包离线复核](v3.36-图文包离线复核.md) | 双平台导出、历史包与逐文件差异 |
| v3.37 | [长稿拆篇的字数与确认](v3.37-长稿拆篇的字数与确认.md) | 逐篇预览、正文还原与并发确认 |
| v3.38 | [平台稿多窗口冲突核对](v3.38-平台稿多窗口冲突核对.md) | 逐项选择、切稿恢复与保存回执 |
| v3.39 | [母稿更新对照与采纳](v3.39-母稿更新对照与采纳.md) | 标题与图注勘误、候选预览、旧方案失效 |
| v3.40 | [嵌套图文按阅读顺序生成平台稿](v3.40-嵌套图文按阅读顺序生成平台稿.md) | 组图展开、封面与编号原图包 |
| v3.41 | [手机照片按预览方向裁切交付](v3.41-手机照片按预览方向裁切交付.md) | 八种 EXIF 方向、两平台裁切成品与旧交付复核 |
| v3.42 | [按母稿版本追溯平台交付](v3.42-按母稿版本追溯平台交付.md) | 同名账号、原始别名、逐次交付证据与分页 |
| v3.43 | [回收站删除清单与交付凭证保留](v3.43-回收站删除清单与交付凭证保留.md) | 删除范围核对、并发清空、H5 凭证与生成中稿件保护 |
| v3.44 | [平台稿 AI 改编的并发、取消与重启恢复](v3.44-平台稿AI改编任务恢复.md) | 双窗口发起、排队取消、回收站解锁、迟到回包 |
| v3.45 | [按实际交付补登平台作品](v3.45-按实际交付补登平台作品.md) | 历史快照补登、并发确认、响应丢失后重试 |
| v3.46 | [长段落连续图卡](v3.46-长段落连续图卡.md) | 分页预览、整组加入、失败续试与编号导出 |
| v3.47 | [按交付续填平台实测](v3.47-按交付续填平台实测.md) | 选择交付、并发续填、历史查看与保存后复制 |
| v3.48 | [平台稿归档与恢复](v3.48-平台稿归档与恢复.md) | 找回原稿、保留交付证据、恢复名额与修订核对 |
| v3.49 | [渠道账号别名管理](v3.49-渠道账号别名管理.md) | 同名区分、改名、停用、并发恢复与历史交付 |
| v3.50 | [从母稿版本复核历史图文包](v3.50-从母稿版本复核历史图文包.md) | 翻页复核、同指纹多次导出、归档稿和停用账号 |
| v3.51 | [平台文案复制前核验](v3.51-平台文案复制前核验.md) | 过期预检、剪贴板反馈、交付登记顺序与迟到响应 |
| v3.52 | [按范围管理平台实测规则](v3.52-按范围管理平台实测规则.md) | 通用与专属值、同名误删、并发写入核对 |
| v3.53 | [同平台稿完整复制](v3.53-同平台稿完整复制.md) | 多账号复用文案、先保存、修订校验、历史隔离 |
| v3.54 | [平台稿创建安全重试](v3.54-平台稿创建安全重试.md) | 响应丢失重试、并发去重、原稿找回与旧库升级 |
| v3.55 | [超长母稿生成边界](v3.55-超长母稿生成边界.md) | 两平台容量、遗漏说明与采纳前核对 |
| v3.56 | [平台正文编辑容量一致性](v3.56-平台正文编辑容量一致性.md) | Unicode 字数、原文插入、实时话题计数与输入法 |
| v3.57 | [平台话题批量录入校验](v3.57-平台话题批量录入校验.md) | 清理去重、批量越界与正文交付隔离 |
| v3.58 | [平台稿刷新恢复](v3.58-平台稿刷新恢复.md) | 未保存副本、窗口隔离、刷新后核对与清理 |
| v3.59 | [刷新时保留保存后的继续编辑](v3.59-刷新时保留保存后的继续编辑.md) | 回执未达后撤回、修订匹配与并发核对 |
| v3.60 | [平台稿加入离开前保存](v3.60-平台稿加入离开前保存.md) | 切换前落盘、在途回执与冲突拦截 |
| v3.61 | [侧栏切换前保存平台稿](v3.61-侧栏切换前保存平台稿.md) | 切稿、投稿目标和关闭侧栏前等待保存 |
| v3.62 | [创建与恢复结果安全打开](v3.62-创建与恢复结果安全打开.md) | 回执期间编辑、自动打开前保存、列表读取重试 |
| v3.63 | [拆篇结果可安全重试](v3.63-拆篇结果可安全重试.md) | 拆篇确认回执、只读核对、并发确认去重 |
| v3.64 | [复核已移动的图文包](v3.64-复核已移动的图文包.md) | 目录选择、原交付校验、取消选择与历史保留 |
| v3.65 | [从平台稿查看更早交付](v3.65-从平台稿查看更早交付.md) | 游标分页、翻页重试、历史图文包与作品登记 |
| v3.66 | [从历史交付进入后台实测](v3.66-从历史交付进入后台实测.md) | 按交付预选、续填历史记录、失败重试与迟到回执 |

> 验收清单章节号以清单本身为准；早期版本合并在 §10 之前的章节里。

## 代码地图（v3 新增部分）

| 领域 | 引擎（Python） | 界面（desktop/ui/src） |
|---|---|---|
| 文章存储、版本、导入、交付 | `ice_agent/documents/`（`store.py`、`service.py`、`schema.py`、`render.py`、`html_import.py`、`ops.py`） | `features/documents/`（`ArticleHome`、`DocumentEditor`（编辑与自动保存）、`EditorToolbar`、`ArticleSettings`、`PasteReportBar`、`DocumentSidePanel`、`docExtensions`） |
| 文章内 AI 助手 | `documents/assist.py`；路由在 `application/documents.py` | `DocumentAssistPanel.tsx` |
| 整篇起草 | `application/documents.py`（`_ai_draft`/`_ai_guided`）→ `creative_chat.py` | `ArticleHome.tsx` 的 AI 起草对话框 |
| 写作技能 | `skills.py`（设置、版本、组合与作用域、参考文件）、`skill_packages.py`（导入导出）、`skill_conflicts.py`（冲突检查） | `features/skills/`（`SkillSettings`、`SkillPackageTools`、`SkillScope`） |
| 兼容、性能、试用 | `documents/compat.py`、`perfsample.py`、`trial.py`；`tools/perf-v3-documents.py`、`tools/field-report.py`（实测汇总） | `CompatRecordPanel`、`PerfReadout`、`features/trial/` |
| 公众号草稿箱同步 | `ice_agent/wechat/`（`client.py` 接口、`sync.py` 单篇与多图文流程）；路由 `application/wechat.py` | `WeChatDraftPanel.tsx`、`WeChatGroupDialog.tsx`、`CoverCrop.tsx` |
| 数据库迁移 | `migrations/v3_schema.py`（v18 起） | — |
| 渲染层可调用的方法 | `application/documents.py` 的 `PUBLIC`、`workbench.py` 的 `METHODS` | `desktop/workbench-methods.cjs`（白名单） |

## 自动测试

```
python -m unittest tests.test_v3_documents tests.test_v3_ops tests.test_v3_assist tests.test_v3_generation \
  tests.test_v3_longimage tests.test_v3_compat tests.test_v3_perf tests.test_v3_trial tests.test_v3_delete \
  tests.test_v3_skill_packages tests.test_v3_skill_scope tests.test_v3_conversation_skills tests.test_v3_list_cache \
  tests.test_v3_skill_files tests.test_v3_skill_conflicts tests.test_v3_field_report tests.test_v3_wechat_drafts tests.test_v3_wechat_response_outcomes tests.test_writing_skills
node desktop/tests/documents-browser.cjs
node desktop/tests/skills-settings-browser.cjs
node desktop/tests/skills-packages-browser.cjs
node desktop/tests/skills-scope-browser.cjs
node desktop/tests/wechat-browser.cjs
node desktop/tests/layout-browser.cjs
node --test desktop/tests/ui-a11y.test.cjs
```
