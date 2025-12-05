const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const csv = require('csv-parser');
const { createObjectCsvWriter } = require('csv-writer');
const bcrypt = require('bcryptjs');

const app = express();
const PORT = 3000;

// IP评论频率限制：60分钟内最多100条
const commentRateLimiter = new Map(); // { ip: { count, resetTime } }
const RATE_LIMIT_WINDOW = 60 * 60 * 1000; // 60分钟
const RATE_LIMIT_MAX = 100; // 最多100条

function checkCommentRateLimit(ip) {
    const now = Date.now();
    const record = commentRateLimiter.get(ip);
    
    if (!record || now > record.resetTime) {
        commentRateLimiter.set(ip, { count: 1, resetTime: now + RATE_LIMIT_WINDOW });
        return { allowed: true, remaining: RATE_LIMIT_MAX - 1 };
    }
    
    if (record.count >= RATE_LIMIT_MAX) {
        const minutesLeft = Math.ceil((record.resetTime - now) / 60000);
        return { allowed: false, remaining: 0, minutesLeft };
    }
    
    record.count++;
    return { allowed: true, remaining: RATE_LIMIT_MAX - record.count };
}

// 定期清理过期记录
setInterval(() => {
    const now = Date.now();
    for (const [ip, record] of commentRateLimiter) {
        if (now > record.resetTime) commentRateLimiter.delete(ip);
    }
}, 10 * 60 * 1000); // 每10分钟清理

// 中间件
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/fontawesome', express.static(path.join(__dirname, 'fontawesome')));
app.use(session({
    secret: 'gimme-real-comments-secret-key',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 24 * 60 * 60 * 1000 }
}));

// CSV 读取辅助函数
function readCSV(filePath) {
    return new Promise((resolve, reject) => {
        const results = [];
        if (!fs.existsSync(filePath)) {
            resolve([]);
            return;
        }
        fs.createReadStream(filePath)
            .pipe(csv())
            .on('data', (data) => results.push(data))
            .on('end', () => resolve(results))
            .on('error', reject);
    });
}

// CSV 写入辅助函数
async function writeCSV(filePath, headers, records) {
    const csvWriter = createObjectCsvWriter({
        path: filePath,
        header: headers
    });
    await csvWriter.writeRecords(records);
}

// 认证中间件
function requireAuth(req, res, next) {
    if (req.session && req.session.isAdmin) {
        next();
    } else {
        res.status(401).json({ error: '未授权' });
    }
}

// ========== API 路由 ==========

// 获取公开的个人信息
app.get('/api/profile', async (req, res) => {
    try {
        const profile = await readCSV(path.join(__dirname, 'data/profile.csv'));
        const publicProfile = {};
        profile.forEach(item => {
            if (item.is_public === 'true') {
                publicProfile[item.key] = item.value;
            }
        });
        res.json(publicProfile);
    } catch (error) {
        res.status(500).json({ error: '读取个人信息失败' });
    }
});

// 获取评论示例
app.get('/api/examples', async (req, res) => {
    try {
        const examples = await readCSV(path.join(__dirname, 'data/examples.csv'));
        res.json(examples.filter(e => e.is_featured === 'true'));
    } catch (error) {
        res.status(500).json({ error: '读取示例失败' });
    }
});

// 默认评分维度配置
const DEFAULT_RATING_DIMENSIONS = [
    { dimension: 'professional', label: '专业能力', icon: 'fas fa-briefcase' },
    { dimension: 'communication', label: '沟通能力', icon: 'fas fa-comment-dots' },
    { dimension: 'reliability', label: '可靠程度', icon: 'fas fa-shield-halved' },
    { dimension: 'creativity', label: '创意水平', icon: 'fas fa-lightbulb' },
    { dimension: 'overall', label: '总体评价', icon: 'fas fa-heart' }
];

// 从评论重新计算评分汇总
async function recalculateRatings() {
    const comments = await readCSV(path.join(__dirname, 'data/comments.csv'));
    
    const ratings = DEFAULT_RATING_DIMENSIONS.map(d => ({
        ...d,
        total_score: 0,
        total_count: 0
    }));
    
    comments.forEach(c => {
        ratings[0].total_score += parseInt(c.rating_professional) || 0;
        ratings[1].total_score += parseInt(c.rating_communication) || 0;
        ratings[2].total_score += parseInt(c.rating_reliability) || 0;
        ratings[3].total_score += parseInt(c.rating_creativity) || 0;
        ratings[4].total_score += parseInt(c.rating_overall) || 0;
    });
    
    if (comments.length > 0) {
        ratings.forEach(r => r.total_count = comments.length);
    }
    
    await writeCSV(path.join(__dirname, 'data/ratings_summary.csv'), [
        { id: 'dimension', title: 'dimension' },
        { id: 'label', title: 'label' },
        { id: 'icon', title: 'icon' },
        { id: 'total_score', title: 'total_score' },
        { id: 'total_count', title: 'total_count' }
    ], ratings);
    
    return ratings;
}

// 获取评分汇总（自动初始化）
async function getRatingsWithInit() {
    let ratings = await readCSV(path.join(__dirname, 'data/ratings_summary.csv'));
    if (!ratings || ratings.length === 0) {
        ratings = await recalculateRatings();
    }
    return ratings;
}

// 获取评分汇总
app.get('/api/ratings', async (req, res) => {
    try {
        const ratings = await getRatingsWithInit();
        const result = ratings.map(r => ({
            dimension: r.dimension,
            label: r.label,
            icon: r.icon,
            average: parseInt(r.total_count) > 0 ? (parseFloat(r.total_score) / parseInt(r.total_count)).toFixed(1) : '0.0',
            count: parseInt(r.total_count) || 0
        }));
        res.json(result);
    } catch (error) {
        res.status(500).json({ error: '读取评分失败' });
    }
});

// 提交新评论
app.post('/api/comments', async (req, res) => {
    try {
        const clientIp = req.ip || req.connection.remoteAddress || 'unknown';
        
        // 检查IP频率限制
        const rateCheck = checkCommentRateLimit(clientIp);
        if (!rateCheck.allowed) {
            return res.status(429).json({ 
                error: `提交太频繁啦！请${rateCheck.minutesLeft}分钟后再试～`,
                retryAfter: rateCheck.minutesLeft
            });
        }
        
        const { content, rating_professional, rating_communication, rating_reliability, rating_creativity, rating_overall } = req.body;
        
        if (!content || content.trim().length < 10) {
            return res.status(400).json({ error: '评论内容至少10个字符' });
        }

        const comments = await readCSV(path.join(__dirname, 'data/comments.csv'));
        const newId = comments.length > 0 ? Math.max(...comments.map(c => parseInt(c.id))) + 1 : 1;
        
        const newComment = {
            id: newId,
            content: content.trim(),
            rating_professional: parseInt(rating_professional) || 5,
            rating_communication: parseInt(rating_communication) || 5,
            rating_reliability: parseInt(rating_reliability) || 5,
            rating_creativity: parseInt(rating_creativity) || 5,
            rating_overall: parseInt(rating_overall) || 5,
            ip: clientIp,
            user_agent: req.get('User-Agent') || 'unknown',
            created_at: new Date().toISOString().replace('T', ' ').substring(0, 19)
        };

        comments.push(newComment);

        await writeCSV(path.join(__dirname, 'data/comments.csv'), [
            { id: 'id', title: 'id' },
            { id: 'content', title: 'content' },
            { id: 'rating_professional', title: 'rating_professional' },
            { id: 'rating_communication', title: 'rating_communication' },
            { id: 'rating_reliability', title: 'rating_reliability' },
            { id: 'rating_creativity', title: 'rating_creativity' },
            { id: 'rating_overall', title: 'rating_overall' },
            { id: 'ip', title: 'ip' },
            { id: 'user_agent', title: 'user_agent' },
            { id: 'created_at', title: 'created_at' }
        ], comments);

        // 重新计算评分汇总（确保数据一致性）
        await recalculateRatings();

        res.json({ success: true, message: '感谢您的评价！' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: '提交评论失败' });
    }
});

// ========== 管理员 API ==========

// 登录
app.post('/api/admin/login', async (req, res) => {
    try {
        const { password } = req.body;
        const profile = await readCSV(path.join(__dirname, 'data/profile.csv'));
        const adminPwd = profile.find(p => p.key === 'admin_password');
        
        if (!adminPwd) {
            return res.status(401).json({ error: '密码未设置' });
        }
        
        // 检查是否是bcrypt哈希（以$2开头）
        const isHashed = adminPwd.value.startsWith('$2');
        let isValid = false;
        
        if (isHashed) {
            isValid = await bcrypt.compare(password, adminPwd.value);
        } else {
            // 兼容旧明文密码，验证后自动升级为哈希
            isValid = (adminPwd.value === password);
            if (isValid) {
                // 自动升级为哈希密码
                const hashedPassword = await bcrypt.hash(password, 10);
                const index = profile.findIndex(p => p.key === 'admin_password');
                profile[index].value = hashedPassword;
                await writeCSV(path.join(__dirname, 'data/profile.csv'), [
                    { id: 'key', title: 'key' },
                    { id: 'value', title: 'value' },
                    { id: 'is_public', title: 'is_public' }
                ], profile);
                console.log('✅ 管理员密码已自动升级为加密存储');
            }
        }
        
        if (isValid) {
            req.session.isAdmin = true;
            res.json({ success: true });
        } else {
            res.status(401).json({ error: '密码错误' });
        }
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: '登录失败' });
    }
});

// 登出
app.post('/api/admin/logout', (req, res) => {
    req.session.destroy();
    res.json({ success: true });
});

// 检查登录状态
app.get('/api/admin/check', (req, res) => {
    res.json({ isAdmin: req.session && req.session.isAdmin === true });
});

// 获取所有评论（管理员）
app.get('/api/admin/comments', requireAuth, async (req, res) => {
    try {
        const comments = await readCSV(path.join(__dirname, 'data/comments.csv'));
        res.json(comments.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)));
    } catch (error) {
        res.status(500).json({ error: '读取评论失败' });
    }
});

// 删除评论（管理员）
app.delete('/api/admin/comments/:id', requireAuth, async (req, res) => {
    try {
        const comments = await readCSV(path.join(__dirname, 'data/comments.csv'));
        const filtered = comments.filter(c => c.id !== req.params.id);
        
        await writeCSV(path.join(__dirname, 'data/comments.csv'), [
            { id: 'id', title: 'id' },
            { id: 'content', title: 'content' },
            { id: 'rating_professional', title: 'rating_professional' },
            { id: 'rating_communication', title: 'rating_communication' },
            { id: 'rating_reliability', title: 'rating_reliability' },
            { id: 'rating_creativity', title: 'rating_creativity' },
            { id: 'rating_overall', title: 'rating_overall' },
            { id: 'ip', title: 'ip' },
            { id: 'user_agent', title: 'user_agent' },
            { id: 'created_at', title: 'created_at' }
        ], filtered);

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: '删除失败' });
    }
});

// 获取所有示例（管理员）
app.get('/api/admin/examples', requireAuth, async (req, res) => {
    try {
        const examples = await readCSV(path.join(__dirname, 'data/examples.csv'));
        res.json(examples);
    } catch (error) {
        res.status(500).json({ error: '读取示例失败' });
    }
});

// 更新示例（管理员）
app.put('/api/admin/examples/:id', requireAuth, async (req, res) => {
    try {
        const examples = await readCSV(path.join(__dirname, 'data/examples.csv'));
        const index = examples.findIndex(e => e.id === req.params.id);
        
        if (index === -1) {
            return res.status(404).json({ error: '示例不存在' });
        }

        examples[index] = { ...examples[index], ...req.body };

        await writeCSV(path.join(__dirname, 'data/examples.csv'), [
            { id: 'id', title: 'id' },
            { id: 'content', title: 'content' },
            { id: 'author', title: 'author' },
            { id: 'position', title: 'position' },
            { id: 'is_featured', title: 'is_featured' }
        ], examples);

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: '更新失败' });
    }
});

// 添加示例（管理员）
app.post('/api/admin/examples', requireAuth, async (req, res) => {
    try {
        const examples = await readCSV(path.join(__dirname, 'data/examples.csv'));
        const newId = examples.length > 0 ? Math.max(...examples.map(e => parseInt(e.id))) + 1 : 1;
        
        const newExample = {
            id: newId,
            content: req.body.content || '',
            author: req.body.author || '',
            position: req.body.position || '',
            is_featured: req.body.is_featured || 'true'
        };

        examples.push(newExample);

        await writeCSV(path.join(__dirname, 'data/examples.csv'), [
            { id: 'id', title: 'id' },
            { id: 'content', title: 'content' },
            { id: 'author', title: 'author' },
            { id: 'position', title: 'position' },
            { id: 'is_featured', title: 'is_featured' }
        ], examples);

        res.json({ success: true, id: newId });
    } catch (error) {
        res.status(500).json({ error: '添加失败' });
    }
});

// 删除示例（管理员）
app.delete('/api/admin/examples/:id', requireAuth, async (req, res) => {
    try {
        const examples = await readCSV(path.join(__dirname, 'data/examples.csv'));
        const filtered = examples.filter(e => e.id !== req.params.id);

        await writeCSV(path.join(__dirname, 'data/examples.csv'), [
            { id: 'id', title: 'id' },
            { id: 'content', title: 'content' },
            { id: 'author', title: 'author' },
            { id: 'position', title: 'position' },
            { id: 'is_featured', title: 'is_featured' }
        ], filtered);

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: '删除失败' });
    }
});

// 获取完整个人信息（管理员）



// 获取完整个人信息（管理员）
app.get('/api/admin/profile', requireAuth, async (req, res) => {
    try {
        const profile = await readCSV(path.join(__dirname, 'data/profile.csv'));
        res.json(profile);
    } catch (error) {
        res.status(500).json({ error: '读取个人信息失败' });
    }
});

// 更新个人信息（管理员）
app.put('/api/admin/profile', requireAuth, async (req, res) => {
    try {
        const profile = await readCSV(path.join(__dirname, 'data/profile.csv'));
        const updates = req.body;

        Object.keys(updates).forEach(key => {
            const index = profile.findIndex(p => p.key === key);
            if (index !== -1) {
                profile[index].value = updates[key].value;
                if (updates[key].is_public !== undefined) {
                    profile[index].is_public = updates[key].is_public;
                }
            }
        });

        await writeCSV(path.join(__dirname, 'data/profile.csv'), [
            { id: 'key', title: 'key' },
            { id: 'value', title: 'value' },
            { id: 'is_public', title: 'is_public' }
        ], profile);

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: '更新失败' });
    }
});

// 获取评分汇总（管理员）
app.get('/api/admin/ratings', requireAuth, async (req, res) => {
    try {
        const ratings = await readCSV(path.join(__dirname, 'data/ratings_summary.csv'));
        const comments = await readCSV(path.join(__dirname, 'data/comments.csv'));
        
        const result = ratings.map(r => ({
            dimension: r.dimension,
            label: r.label,
            icon: r.icon,
            average: r.total_count > 0 ? (parseFloat(r.total_score) / parseInt(r.total_count)).toFixed(1) : '0.0',
            count: parseInt(r.total_count),
            total_score: parseInt(r.total_score)
        }));

        res.json({
            ratings: result,
            totalComments: comments.length
        });
    } catch (error) {
        res.status(500).json({ error: '读取评分失败' });
    }
});

// 页面路由
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public/index.html'));
});

app.get('/submit', (req, res) => {
    res.sendFile(path.join(__dirname, 'public/submit.html'));
});

app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public/admin.html'));
});

// 处理命令行参数：修改管理员密码
if (process.argv.includes('--change-password')) {
    const args = process.argv;
    const index = args.indexOf('--change-password');
    if (index === -1) {
        console.error('缺少--change-password参数');
        process.exit(1);
    }
    const oldPassword = args[index + 1];
    const newPassword = args[index + 2];
    if (!oldPassword || !newPassword) {
        console.error('使用方法：node server.js --change-password <旧密码> <新密码>');
        process.exit(1);
    }

    // 读取个人信息文件
    readCSV(path.join(__dirname, 'data/profile.csv'))
        .then(profile => {
            const adminPwd = profile.find(p => p.key === 'admin_password');
            if (!adminPwd) {
                console.error('未找到管理员密码');
                process.exit(1);
            }
            // 验证旧密码
            bcrypt.compare(oldPassword, adminPwd.value)
                .then(isMatch => {
                    if (!isMatch) {
                        console.error('旧密码不正确');
                        process.exit(1);
                    }
                    // 哈希新密码
                    bcrypt.hash(newPassword, 10)
                        .then(hashedPassword => {
                            // 更新个人信息
                            const updatedProfile = profile.map(p => 
                                p.key === 'admin_password' ? { ...p, value: hashedPassword } : p
                            );
                            return writeCSV(path.join(__dirname, 'data/profile.csv'), [
                                { id: 'key', title: 'key' },
                                { id: 'value', title: 'value' },
                                { id: 'is_public', title: 'is_public' }
                            ], updatedProfile);
                        })
                        .then(() => {
                            console.log('管理员密码已成功修改');
                            process.exit(0);
                        })
                        .catch(err => {
                            console.error('密码哈希失败:', err);
                            process.exit(1);
                        });
                })
                .catch(err => {
                    console.error('密码验证失败:', err);
                    process.exit(1);
                });
        })
        .catch(err => {
            console.error('读取个人信息失败:', err);
            process.exit(1);
        });
} else {
    app.listen(PORT, () => {
        console.log(`🚀 GimmeRealComments 运行在 http://localhost:${PORT}`);
        console.log(`📝 写评价: http://localhost:${PORT}/submit`);
        console.log(`🔐 管理后台: http://localhost:${PORT}/admin`);
        console.log(`🔑 默认管理密码: admin123`);
    });
}
