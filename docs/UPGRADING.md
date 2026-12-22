# NexAudit-CatPawStudio（灵猫） UPGRADING

- 目前是指定 mis 号，后续需要实现内部的 sso 登录，取消使用指定 mis 的缺陷
- 目前使用逻辑是把灵猫 agent 封装成工具（ask_nexaudit_agent）供 dsh 调用，并不是直接和灵猫交互，后续需要修改
