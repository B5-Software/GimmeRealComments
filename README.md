# Gimme Real Comments

一个收集真实评价的系统 - 让访客对你发表真实看法，支持多维度星级评分和文本评价。

## 功能特点

- 🏠 **首页展示**
  - 个人信息展示（头像、姓名、简介、社交链接）
  - 多维度星级评分汇总（专业能力、沟通能力、可靠程度、创意水平、总体评价）
  - 精选评价示例展示
  - 访客评价提交表单

- 🔐 **管理后台**
  - 评论管理：查看所有评论（内容、时间、IP、UA），删除评论
  - 评论示例：添加/编辑/删除首页展示的精选评价
  - 个人信息：编辑公开显示的个人资料
  - 评分统计：查看各维度评分数据

## 技术栈

- **后端**: Node.js + Express
- **数据存储**: CSV 文件（轻量级，无需数据库）
- **前端**: 原生 HTML/CSS/JavaScript
- **图标**: FontAwesome 6.5.1（本地化）

## 数据文件

所有数据存储在 `data/` 目录下的 CSV 文件中：

- `comments.csv` - 访客评论数据
- `profile.csv` - 个人信息配置
- `examples.csv` - 首页展示的评价示例
- `ratings_summary.csv` - 评分汇总统计

## 快速开始

```bash
# 安装依赖
npm install

# 启动服务
npm start
```

服务启动后访问：
- 首页: http://localhost:3000
- 管理后台: http://localhost:3000/admin

## 默认管理密码

```
admin123
```


## 管理员密码修改

出于安全考虑，前端和API均不支持直接修改管理员密码。

如需修改密码，请通过命令行运行：

```bash
npm run change-password -- <旧密码> <新密码>
```

或

```bash
node server.js --change-password <旧密码> <新密码>
```

修改成功后请妥善保存新密码。

## 项目结构

```
GimmeRealComments/
├── server.js              # 服务端入口
├── package.json           # 项目配置
├── data/                  # 数据目录
│   ├── comments.csv       # 评论数据
│   ├── profile.csv        # 个人信息
│   ├── examples.csv       # 评价示例
│   └── ratings_summary.csv# 评分汇总
├── public/                # 静态文件
│   ├── index.html         # 首页
│   └── admin.html         # 管理后台
└── fontawesome/           # FontAwesome 本地化
    └── css/
        └── all.min.css
```

## 字体图标（FontAwesome）

- 本地化版本存储在 `fontawesome/` 目录下。
- 如果本地加载失败，将自动切换到 CDN 资源。
- 注意：`fontawesome/` 目录已被添加到 `.gitignore` 中，不会被版本控制。

## 评论速率限制

- 速率限制配置位于 `server.js` 文件中：
  - `RATE_LIMIT_WINDOW`：限制窗口时间（毫秒）
  - `RATE_LIMIT_MAX`：允许的最大请求数
- 示例修改：

  ```javascript
  // 修改为60分钟内最多200条评论
  const RATE_LIMIT_WINDOW = 60 * 60 * 1000; // 60分钟
  const RATE_LIMIT_MAX = 200; // 最多200条
  ```

## License

B5-Software Free and Open Knowledge Public License Version 1.0-Permissive
