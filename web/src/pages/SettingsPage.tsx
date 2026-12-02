import { useEffect, useState } from 'react';
import { Save, Check, Eye, EyeOff, Zap, Loader2 } from 'lucide-react';
import { ConfirmModal } from '@/components/modals/ConfirmModal';
import {
  getConfig,
  saveConfig,
  testDeepSeekConfig,
  testWhisperConfig,
  generateApiToken,
  getApiTokenStatus,
  type AppConfig,
} from '@/lib/api';
import { copyText } from '@/lib/clipboard';

interface SettingsPageProps {
  isLoggedIn: boolean;
  onConfigSaved: (config: AppConfig) => void;
  onRequireLogin: () => void;
}

const cardStyle: React.CSSProperties = {
  background: 'var(--canvas)',
  border: '1px solid var(--hairline)',
};

const inputStyle: React.CSSProperties = {
  background: 'var(--canvas)',
  border: '1px solid var(--hairline)',
  color: 'var(--ink)',
  borderRadius: '0.625rem',
  padding: '0.5rem 0.75rem',
  fontSize: 13,
  width: '100%',
  outline: 'none',
};

const labelStyle: React.CSSProperties = {
  fontSize: 12,
  color: 'var(--steel)',
  marginBottom: 4,
  display: 'block',
};

function LogoIcon({ letter, gradient }: { letter: string; gradient: string }) {
  return (
    <div
      className="w-9 h-9 rounded-md flex items-center justify-center shrink-0"
      style={{ background: gradient, boxShadow: '0 2px 8px rgba(0,0,0,0.12)' }}
    >
      <span className="text-white font-bold text-sm">{letter}</span>
    </div>
  );
}

function SectionTitle({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="flex flex-col gap-0.5 flex-1">
      <span className="font-semibold text-sm" style={{ color: 'var(--ink)' }}>
        {title}
      </span>
      <span className="text-xs" style={{ color: 'var(--stone)' }}>
        {desc}
      </span>
    </div>
  );
}

function KeyStatus({ configured }: { configured: boolean | undefined }) {
  if (configured) {
    return (
      <span
        className="inline-flex items-center gap-1 text-xs"
        style={{ color: 'var(--brand-green-deep)' }}
      >
        <Check className="w-3 h-3" /> 已配置
      </span>
    );
  }
  return (
    <span className="text-xs" style={{ color: 'var(--muted)' }}>
      未配置
    </span>
  );
}

export function SettingsPage({
  isLoggedIn,
  onConfigSaved,
  onRequireLogin,
}: SettingsPageProps) {
  const [deepseekKey, setDeepseekKey] = useState('');
  const [deepseekModel, setDeepseekModel] = useState('deepseek-v4-flash');
  const [deepseekApiUrl, setDeepseekApiUrl] = useState('https://api.deepseek.com/v1');
  const [whisperKey, setWhisperKey] = useState('');
  const [whisperApiUrl, setWhisperApiUrl] = useState('https://api.siliconflow.cn/v1');
  const [whisperModel, setWhisperModel] = useState('TeleAI/TeleSpeechASR');
  const [embeddingModel, setEmbeddingModel] = useState('BAAI/bge-m3');
  const [visionModel, setVisionModel] = useState('');
  const [defaultCategory, setDefaultCategory] = useState('待整理');
  const [ytDlpCookies, setYtDlpCookies] = useState('');
  const [obsidianVault, setObsidianVault] = useState('');
  const [obsidianSubfolder, setObsidianSubfolder] = useState('BiliStudy');

  const [apiKeySet, setApiKeySet] = useState(false);
  const [whisperKeySet, setWhisperKeySet] = useState(false);
  const [ytDlpCookiesSet, setYtDlpCookiesSet] = useState(false);
  const [apiToken, setApiToken] = useState('');
  const [apiTokenSet, setApiTokenSet] = useState(false);

  const [status, setStatus] = useState<{ msg: string; type: 'ok' | 'error' | 'info' } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [showDeepseekKey, setShowDeepseekKey] = useState(false);
  const [showWhisperKey, setShowWhisperKey] = useState(false);
  const [testingDeepseek, setTestingDeepseek] = useState(false);
  const [testingWhisper, setTestingWhisper] = useState(false);
  const [confirmClearCookies, setConfirmClearCookies] = useState(false);
  // Set when GET /api/config fails: saving now would overwrite the user's
  // stored base_url / model with the form's defaults, so we block it.
  const [configError, setConfigError] = useState('');

  async function loadConfig() {
    try {
      const cfg = await getConfig({ rethrow: true });
      setDeepseekModel(cfg.deepseek_model || 'deepseek-v4-flash');
      setDeepseekApiUrl(cfg.deepseek_base_url || 'https://api.deepseek.com/v1');
      setWhisperApiUrl(cfg.whisper_base_url || 'https://api.siliconflow.cn/v1');
      setWhisperModel(cfg.whisper_model || 'TeleAI/TeleSpeechASR');
      setEmbeddingModel(cfg.embedding_model || 'BAAI/bge-m3');
      setVisionModel(cfg.vision_model || '');
      setDefaultCategory(cfg.default_category || '待整理');
      setObsidianVault(cfg.obsidian_vault_name || '');
      setObsidianSubfolder(cfg.obsidian_folder || 'BiliStudy');
      setApiKeySet(!!cfg.api_key_set);
      setWhisperKeySet(!!cfg.whisper_api_key_set);
      setYtDlpCookiesSet(!!cfg.yt_dlp_cookies_set);
      setApiTokenSet(!!cfg.api_token_set);
      setConfigError('');
    } catch (err: any) {
      setConfigError(err?.message || '配置加载失败');
    }
  }

  useEffect(() => {
    void loadConfig();
    getApiTokenStatus().then((r) => setApiTokenSet(!!r.has_token)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleTestDeepseek() {
    if (!isLoggedIn) {
      setStatus({ msg: '请先登录', type: 'error' });
      onRequireLogin();
      return;
    }
    setTestingDeepseek(true);
    setStatus(null);
    try {
      await testDeepSeekConfig({
        api_key: deepseekKey.trim(),
        base_url: deepseekApiUrl.trim(),
        model: deepseekModel.trim(),
      });
      setStatus({ msg: 'DeepSeek 连接成功', type: 'ok' });
    } catch (err: any) {
      setStatus({ msg: 'DeepSeek 测试失败：' + (err.message || ''), type: 'error' });
    } finally {
      setTestingDeepseek(false);
    }
  }

  async function handleTestWhisper() {
    if (!isLoggedIn) {
      setStatus({ msg: '请先登录', type: 'error' });
      onRequireLogin();
      return;
    }
    setTestingWhisper(true);
    setStatus(null);
    try {
      await testWhisperConfig({
        whisper_api_key: whisperKey.trim(),
        whisper_base_url: whisperApiUrl.trim(),
        whisper_model: whisperModel.trim(),
      });
      setStatus({ msg: 'Whisper 连接成功', type: 'ok' });
    } catch (err: any) {
      setStatus({ msg: 'Whisper 测试失败：' + (err.message || ''), type: 'error' });
    } finally {
      setTestingWhisper(false);
    }
  }


  function handleClearYtDlpCookies() {
    if (!isLoggedIn) {
      setStatus({ msg: '请先登录', type: 'error' });
      onRequireLogin();
      return;
    }
    setConfirmClearCookies(true);
  }

  async function doClearYtDlpCookies() {
    setSaving(true);
    setStatus(null);
    try {
      const data = await saveConfig({ clear_yt_dlp_cookies: '1' } as any);
      onConfigSaved(data.config);
      setYtDlpCookiesSet(false);
      setYtDlpCookies('');
      setStatus({ msg: 'yt-dlp Cookies 已清空', type: 'ok' });
    } catch (err: any) {
      setStatus({ msg: err.message || '清空失败', type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  // One-liner the user pastes into bilibili.com's dev-tools console. It grabs
  // the page cookies, keeps the keys our backend needs (incl. SESSDATA), and
  // copies them to the clipboard so the user can paste them into the field.
  const BILI_COOKIE_SCRIPT = [
    "(() => {",
    "  const keep = ['SESSDATA','bili_jct','buvid3','buvid4','DedeUserID','DedeUserID__ckMd5','sid'];",
    "  const parts = document.cookie.split(';').map(s => s.trim()).filter(Boolean);",
    "  const picked = parts.filter(p => keep.some(k => p.startsWith(k + '=')));",
    "  if (!picked.length) { alert('未找到 SESSDATA，请确认已登录 bilibili.com'); return; }",
    "  const out = picked.join('; ');",
    "  const copy = (t) => { const el = document.createElement('textarea'); el.value = t; el.style.position='fixed'; el.style.left='-9999px'; document.body.appendChild(el); el.select(); document.execCommand('copy'); document.body.removeChild(el); };",
    "  copy(out);",
    "  alert('已复制 cookies 到剪贴板，回到 BiliStudy 设置页粘贴即可。');",
    "})()",
  ].join('');

  async function handleCopyBiliScript() {
    try {
      await copyText(BILI_COOKIE_SCRIPT);
      setStatus({ msg: '已复制提取脚本。到 bilibili.com 按 F12 → Console 粘贴运行，再回到这里粘贴结果。', type: 'info' });
    } catch {
      setStatus({ msg: '复制失败，请手动复制', type: 'error' });
    }
  }

  async function handleGenerateToken() {
    if (!isLoggedIn) {
      setStatus({ msg: '请先登录', type: 'error' });
      onRequireLogin();
      return;
    }
    setStatus(null);
    try {
      const data = await generateApiToken();
      setApiToken(data.token || '');
      setApiTokenSet(true);
      setStatus({ msg: '已生成新的 API Token，请妥善保存。', type: 'ok' });
    } catch (err: any) {
      setStatus({ msg: err.message || '生成失败', type: 'error' });
    }
  }

  async function handleCopyToken() {
    if (!apiToken) return;
    try {
      await copyText(apiToken);
      setStatus({ msg: 'API Token 已复制到剪贴板', type: 'ok' });
    } catch {
      setStatus({ msg: '复制失败，请手动复制', type: 'error' });
    }
  }

  async function handleSave() {
    if (!isLoggedIn) {
      setStatus({ msg: '请先登录', type: 'error' });
      onRequireLogin();
      return;
    }
    if (configError) {
      setStatus({ msg: '配置尚未加载成功，已阻止保存以免覆盖现有设置，请先重试加载', type: 'error' });
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const payload: Partial<AppConfig> = {
        deepseek_model: deepseekModel.trim(),
        deepseek_base_url: deepseekApiUrl.trim(),
        whisper_base_url: whisperApiUrl.trim() || 'https://api.siliconflow.cn/v1',
        whisper_model: whisperModel.trim() || 'TeleAI/TeleSpeechASR',
        embedding_model: embeddingModel.trim() || 'BAAI/bge-m3',
        vision_model: visionModel.trim(),
        default_category: defaultCategory.trim() || '待整理',
        obsidian_vault_name: obsidianVault.trim(),
        obsidian_folder: obsidianSubfolder.trim() || 'BiliStudy',
      };
      // Only forward keys when the user actually typed something — otherwise
      // we'd overwrite the encrypted-at-rest value with an empty string.
      if (deepseekKey.trim()) (payload as any).api_key = deepseekKey.trim();
      if (whisperKey.trim()) (payload as any).whisper_api_key = whisperKey.trim();
      if (ytDlpCookies.trim()) (payload as any).yt_dlp_cookies = ytDlpCookies.trim();

      const data = await saveConfig(payload);
      onConfigSaved(data.config);
      setApiKeySet(!!data.config.api_key_set);
      setWhisperKeySet(!!data.config.whisper_api_key_set);
      setYtDlpCookiesSet(!!data.config.yt_dlp_cookies_set);
      setDeepseekKey('');
      setWhisperKey('');
      setYtDlpCookies('');
      setStatus({ msg: '设置已保存', type: 'ok' });
    } catch (err: any) {
      setStatus({ msg: err.message || '保存失败', type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto px-8 py-8">
      <div className="mb-6">
        <h2 className="text-xl font-bold" style={{ color: 'var(--ink)' }}>
          设置
        </h2>
        <p className="text-sm mt-0.5" style={{ color: 'var(--stone)' }}>
          配置 API Key、Whisper 和 Obsidian 集成。
        </p>
      </div>

      {configError && (
        <div
          className="mb-4 max-w-4xl rounded-lg px-4 py-3 text-xs flex flex-wrap items-center gap-2"
          style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)', color: 'var(--brand-error)' }}
        >
          <span>配置加载失败：{configError}。为避免用默认值覆盖已保存的 API 地址等设置，保存已暂时禁用。</span>
          <button
            type="button"
            onClick={() => { setStatus(null); void loadConfig(); }}
            className="px-2.5 py-1 rounded-full font-medium"
            style={{ background: 'var(--canvas)', border: '1px solid rgba(239,68,68,0.3)' }}
          >
            重试加载
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 max-w-4xl">
        {/* DeepSeek */}
        <div className="rounded-lg p-5 flex flex-col gap-4" style={cardStyle}>
          <div className="flex items-center gap-3">
            <LogoIcon letter="DS" gradient="linear-gradient(135deg,#4f8ef7,#6366f1)" />
            <SectionTitle title="DeepSeek API" desc="用于生成视频总结，兼容 OpenAI 协议。" />
          </div>

          <div>
            <label style={labelStyle}>API Key</label>
            <div className="relative">
              <input
                style={{ ...inputStyle, paddingRight: 40 }}
                type={showDeepseekKey ? 'text' : 'password'}
                placeholder={apiKeySet ? '已保存，留空则不修改' : 'sk-...'}
                value={deepseekKey}
                onChange={(e) => setDeepseekKey(e.target.value)}
              />
              <button
                type="button"
                onClick={() => setShowDeepseekKey((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md"
                style={{ color: 'var(--stone)' }}
              >
                {showDeepseekKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <div className="mt-2 flex items-center justify-between gap-2">
              <KeyStatus configured={apiKeySet} />
              <button
                type="button"
                onClick={handleTestDeepseek}
                disabled={testingDeepseek}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium transition-all  disabled:opacity-60"
                style={{ background: 'rgba(55,114,207,0.15)', color: 'var(--brand-tag)', border: '1px solid var(--hairline)' }}
              >
                {testingDeepseek ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
                {testingDeepseek ? '测试中…' : '测试连接'}
              </button>
            </div>
          </div>

          <div className="border-t pt-3" style={{ borderColor: 'rgba(55,114,207,0.15)' }}>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label style={labelStyle}>模型</label>
                <input
                  style={inputStyle}
                  type="text"
                  value={deepseekModel}
                  onChange={(e) => setDeepseekModel(e.target.value)}
                />
              </div>
              <div>
                <label style={labelStyle}>API 地址</label>
                <input
                  style={inputStyle}
                  type="text"
                  value={deepseekApiUrl}
                  onChange={(e) => setDeepseekApiUrl(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Whisper */}
        <div className="rounded-lg p-5 flex flex-col gap-4" style={cardStyle}>
          <div className="flex items-center gap-3">
            <LogoIcon letter="W" gradient="linear-gradient(135deg,var(--primary),var(--brand-green))" />
            <SectionTitle
              title="Whisper API"
              desc="把没有字幕的视频转写成文本，推荐硅基流动 / OpenAI。"
            />
          </div>

          <div>
            <label style={labelStyle}>API Key</label>
            <div className="relative">
              <input
                style={{ ...inputStyle, paddingRight: 40 }}
                type={showWhisperKey ? 'text' : 'password'}
                placeholder={whisperKeySet ? '已保存，留空则不修改' : 'sk-...'}
                value={whisperKey}
                onChange={(e) => setWhisperKey(e.target.value)}
              />
              <button
                type="button"
                onClick={() => setShowWhisperKey((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md"
                style={{ color: 'var(--stone)' }}
              >
                {showWhisperKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <div className="mt-2 flex items-center justify-between gap-2">
              <KeyStatus configured={whisperKeySet} />
              <button
                type="button"
                onClick={handleTestWhisper}
                disabled={testingWhisper}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium transition-all  disabled:opacity-60"
                style={{ background: 'rgba(55,114,207,0.15)', color: 'var(--brand-tag)', border: '1px solid var(--hairline)' }}
              >
                {testingWhisper ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
                {testingWhisper ? '测试中…' : '测试连接'}
              </button>
            </div>
          </div>

          <div className="border-t pt-3" style={{ borderColor: 'rgba(55,114,207,0.15)' }}>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label style={labelStyle}>API 地址</label>
                <input
                  style={inputStyle}
                  type="text"
                  value={whisperApiUrl}
                  onChange={(e) => setWhisperApiUrl(e.target.value)}
                />
              </div>
              <div>
                <label style={labelStyle}>模型</label>
                <input
                  style={inputStyle}
                  type="text"
                  value={whisperModel}
                  onChange={(e) => setWhisperModel(e.target.value)}
                />
              </div>
            </div>
            <div className="mt-3">
              <label style={labelStyle}>Embedding 模型（语义搜索）</label>
              <input
                style={inputStyle}
                type="text"
                value={embeddingModel}
                onChange={(e) => setEmbeddingModel(e.target.value)}
                placeholder="BAAI/bge-m3"
              />
            </div>
            <div className="mt-3">
              <label style={labelStyle}>视觉模型（画面理解，可选）</label>
              <input
                style={inputStyle}
                type="text"
                value={visionModel}
                onChange={(e) => setVisionModel(e.target.value)}
                placeholder="例如 Qwen/Qwen2.5-VL-72B-Instruct，留空则关闭画面分析"
              />
              <p className="text-xs mt-1.5" style={{ color: 'var(--stone)' }}>
                复用上方 SiliconFlow 的 API Key 与地址。填写后，总结 B站视频时会额外提取关键帧做画面分析，追加「画面内容」章节。
              </p>
            </div>
          </div>
        </div>

        {/* General */}
        <div className="rounded-lg p-5 flex flex-col gap-4" style={cardStyle}>
          <div className="flex items-center gap-3">
            <LogoIcon letter="G" gradient="linear-gradient(135deg,#34d399,#06b6d4)" />
            <SectionTitle title="通用偏好" desc="控制新总结被创建后使用的保存分类与平台 Cookies。" />
          </div>

          <div>
            <label style={labelStyle}>默认保存分类</label>
            <input
              style={inputStyle}
              type="text"
              value={defaultCategory}
              onChange={(e) => setDefaultCategory(e.target.value)}
            />
          </div>

          <div className="border-t pt-3" style={{ borderColor: 'rgba(55,114,207,0.15)' }}>
            <div className="flex items-center justify-between gap-2 flex-wrap mb-1">
              <label style={labelStyle}>yt-dlp Cookies（B站高清下载 / 抖音 / 小红书等）</label>
              <button
                type="button"
                onClick={handleCopyBiliScript}
                className="text-xs px-2.5 py-1 rounded-full font-medium"
                style={{ color: 'var(--brand-tag)', background: 'rgba(55,114,207,0.10)', border: '1px solid rgba(55,114,207,0.22)' }}
              >
                复制 B站提取脚本
              </button>
            </div>
            <textarea
              style={{ ...inputStyle, minHeight: 120, resize: 'vertical', fontFamily: '"Geist Mono", "SF Mono", Menlo, Consolas, monospace', fontSize: 12 }}
              placeholder={ytDlpCookiesSet ? '已保存，留空则不修改；粘贴新内容后保存可更新' : '粘贴提取到的 cookies；留空保存不会修改现有 Cookies'}
              value={ytDlpCookies}
              onChange={(e) => setYtDlpCookies(e.target.value)}
            />
            <div className="mt-1.5 flex items-center justify-between gap-2 flex-wrap">
              <KeyStatus configured={ytDlpCookiesSet} />
              <span className="text-xs" style={{ color: 'var(--stone)' }}>
                Cookies 会加密保存；留空保存不会修改现有 Cookies。
              </span>
              {ytDlpCookiesSet && (
                <button
                  type="button"
                  onClick={handleClearYtDlpCookies}
                  className="text-xs px-2 py-1 rounded-full font-medium"
                  style={{ color: 'var(--brand-error)', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.20)' }}
                >
                  清空 Cookies
                </button>
              )}
            </div>
            <div className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--stone)' }}>
              <b>一键提取：</b>点「复制 B站提取脚本」→ 打开 <b>bilibili.com</b> 并按 <b>F12</b> → 切到 <b>Console</b>（控制台）→ 粘贴运行 → 自动复制 → 回到本页粘贴到上方输入框即可。
            </div>
            <div className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--stone)' }}>
              脚本会提取 <span style={{ color: 'var(--brand-tag)', fontFamily: '"Geist Mono", monospace' }}>SESSDATA</span> 等 B站 cookies，用于解锁 <b>1080p 高清下载</b>（未登录时自动降级到 360p）。也可手动复制：浏览器登录 bilibili.com → F12 → Application → Cookies → 复制 bilibili.com 下的整段 cookies。
            </div>
            <div
              className="mt-2 rounded-md px-3 py-2 text-xs leading-relaxed"
              style={{ background: 'rgba(55,114,207,0.08)', border: '1px solid rgba(55,114,207,0.18)', color: 'var(--steel)' }}
            >
              粘贴内容需包含类似下面格式的一行（Netscape cookies.txt 或 header 格式均可，可直接整段粘贴）：
              <div
                className="mt-1 rounded px-2 py-1 overflow-x-auto whitespace-pre"
                style={{ background: 'rgba(0,0,0,0.05)', fontFamily: '"Geist Mono", monospace', fontSize: 11 }}
              >
                bilibili.com&#9;TRUE&#9;/&#9;FALSE&#9;2147483647&#9;SESSDATA&#9;你的SESSDATA值
              </div>
              或：<span style={{ fontFamily: '"Geist Mono", monospace' }}>SESSDATA=你的SESSDATA值; bili_jct=...</span>
            </div>
          </div>
        </div>

        {/* Obsidian */}
        <div className="rounded-lg p-5 flex flex-col gap-4" style={cardStyle}>
          <div className="flex items-center gap-3">
            <LogoIcon letter="O" gradient="var(--primary)" />
            <SectionTitle
              title="Obsidian Vault"
              desc="通过浏览器拉起本机 Obsidian 客户端接收笔记。"
            />
          </div>

          <div>
            <label style={labelStyle}>Vault 名称</label>
            <input
              style={inputStyle}
              type="text"
              placeholder="例如 MyVault"
              value={obsidianVault}
              onChange={(e) => setObsidianVault(e.target.value)}
            />
            <p className="text-xs mt-1.5" style={{ color: 'var(--stone)' }}>
              就是 Obsidian 侧栏顶部显示的 vault 名；留空则由 Obsidian 默认 vault 接收。
            </p>
          </div>

          <div>
            <label style={labelStyle}>Vault 中的子文件夹</label>
            <input
              style={inputStyle}
              type="text"
              value={obsidianSubfolder}
              onChange={(e) => setObsidianSubfolder(e.target.value)}
            />
          </div>
        </div>

        {/* API 访问 / MCP */}
        <div className="rounded-lg p-5 flex flex-col gap-4" style={cardStyle}>
          <div className="flex items-center gap-3">
            <LogoIcon letter="A" gradient="linear-gradient(135deg,#f59e0b,#ef4444)" />
            <SectionTitle
              title="API 访问 / MCP"
              desc="生成一个 API Token，供 MCP / OpenAPI / Agent 以 Bearer 方式调用你的收藏库。"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <KeyStatus configured={apiTokenSet} />
              <button
                type="button"
                onClick={handleGenerateToken}
                className="text-xs px-2.5 py-1 rounded-full font-medium"
                style={{ background: 'rgba(245,158,11,0.12)', color: 'var(--brand-warn)', border: '1px solid rgba(245,158,11,0.25)' }}
              >
                {apiTokenSet ? '重新生成 Token' : '生成 Token'}
              </button>
            </div>
            {apiToken && (
              <div className="mt-2 flex items-center gap-2">
                <code
                  className="flex-1 truncate rounded-md px-3 py-2 text-xs"
                  style={{ background: 'rgba(0,0,0,0.05)', fontFamily: '"Geist Mono", monospace', color: 'var(--ink)' }}
                >
                  {apiToken}
                </code>
                <button
                  type="button"
                  onClick={handleCopyToken}
                  className="text-xs px-2.5 py-1 rounded-full font-medium"
                  style={{ color: 'var(--brand-tag)', background: 'rgba(55,114,207,0.10)', border: '1px solid rgba(55,114,207,0.22)' }}
                >
                  复制
                </button>
              </div>
            )}
            <p className="text-xs mt-2 leading-relaxed" style={{ color: 'var(--stone)' }}>
              MCP 端点：<code style={{ fontFamily: '"Geist Mono", monospace' }}>/api/mcp</code>；OpenAPI 文档：<code style={{ fontFamily: '"Geist Mono", monospace' }}>/api/openapi.json</code>；发现文件：<code style={{ fontFamily: '"Geist Mono", monospace' }}>/.well-known/mcp.json</code>。调用时携带请求头 <code style={{ fontFamily: '"Geist Mono", monospace' }}>Authorization: Bearer &lt;token&gt;</code>。
            </p>
          </div>
        </div>
      </div>

      <div className="flex justify-end items-center gap-3 max-w-4xl mt-6">
        {status && (
          <span
            className="text-xs px-3 py-1.5 rounded-lg"
            style={{
              background:
                status.type === 'ok'
                  ? 'rgba(5,150,105,0.10)'
                  : status.type === 'error'
                    ? 'rgba(239,68,68,0.10)'
                    : 'rgba(55,114,207,0.15)',
              color:
                status.type === 'ok'
                  ? 'var(--primary)'
                  : status.type === 'error'
                    ? 'var(--brand-error)'
                    : 'var(--brand-tag)',
              border: `1px solid ${
                status.type === 'ok'
                  ? 'rgba(5,150,105,0.25)'
                  : status.type === 'error'
                    ? 'rgba(239,68,68,0.25)'
                    : 'var(--hairline)'
              }`,
            }}
          >
            {status.msg}
          </span>
        )}
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || !!configError}
          className="flex items-center gap-2 px-6 py-2.5 rounded-full text-sm font-medium transition-all duration-200   disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:scale-100"
          style={{
            background: 'var(--primary)',
            color: 'var(--on-primary)',
          }}
        >
          <Save className="w-4 h-4" />
          {saving ? '保存中…' : '保存设置'}
        </button>
      </div>

      <ConfirmModal
        open={confirmClearCookies}
        title="清空 Cookies"
        message="确定清空已保存的 yt-dlp Cookies 吗？"
        confirmLabel="清空"
        danger
        onConfirm={doClearYtDlpCookies}
        onClose={() => setConfirmClearCookies(false)}
      />
    </div>
  );
}
