import { useEffect, useState } from 'react';
import { Save, Check } from 'lucide-react';
import { ConfirmModal } from '@/components/modals/ConfirmModal';
import {
  getConfig,
  saveConfig,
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
  background: 'var(--surface-elevated)',
  border: '1px solid var(--hairline)',
  borderRadius: 'var(--radius-sm)',
};

const inputStyle: React.CSSProperties = {
  background: 'var(--surface)',
  border: '1px solid var(--hairline)',
  color: 'var(--ink)',
  borderRadius: 'var(--radius-xs)',
  padding: '0.5rem 0.75rem',
  fontSize: 13,
  width: '100%',
};

const labelStyle: React.CSSProperties = {
  fontSize: 11,
  letterSpacing: '0.08em',
  color: 'var(--stone)',
  marginBottom: 5,
  display: 'block',
};

function SectionMark({ letter, tone }: { letter: string; tone: string }) {
  return (
    <div
      className="w-9 h-9 flex items-center justify-center shrink-0"
      style={{ border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)', background: 'var(--surface)' }}
    >
      <span className="serif-display text-base leading-none" style={{ color: tone }}>{letter}</span>
    </div>
  );
}

function SectionTitle({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="flex flex-col gap-1 flex-1">
      <span className="serif-display text-[15px]" style={{ color: 'var(--ink)' }}>
        {title}
      </span>
      <span className="text-xs leading-relaxed" style={{ color: 'var(--stone)' }}>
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
  const [defaultCategory, setDefaultCategory] = useState('待整理');
  const [ytDlpCookies, setYtDlpCookies] = useState('');
  const [obsidianVault, setObsidianVault] = useState('');
  const [obsidianSubfolder, setObsidianSubfolder] = useState('BiliStudy');

  const [ytDlpCookiesSet, setYtDlpCookiesSet] = useState(false);
  const [apiToken, setApiToken] = useState('');
  const [apiTokenSet, setApiTokenSet] = useState(false);

  const [status, setStatus] = useState<{ msg: string; type: 'ok' | 'error' | 'info' } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [confirmClearCookies, setConfirmClearCookies] = useState(false);
  // Set when GET /api/config fails: saving now would overwrite the user's
  // stored settings with the form's defaults, so we block it.
  const [configError, setConfigError] = useState('');

  async function loadConfig() {
    try {
      const cfg = await getConfig({ rethrow: true });
      setDefaultCategory(cfg.default_category || '待整理');
      setObsidianVault(cfg.obsidian_vault_name || '');
      setObsidianSubfolder(cfg.obsidian_folder || 'BiliStudy');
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
        default_category: defaultCategory.trim() || '待整理',
        obsidian_vault_name: obsidianVault.trim(),
        obsidian_folder: obsidianSubfolder.trim() || 'BiliStudy',
      };
      // Only forward cookies when the user typed something — otherwise we'd
      // overwrite the encrypted-at-rest value with an empty string.
      if (ytDlpCookies.trim()) (payload as any).yt_dlp_cookies = ytDlpCookies.trim();

      const data = await saveConfig(payload);
      onConfigSaved(data.config);
      setYtDlpCookiesSet(!!data.config.yt_dlp_cookies_set);
      setYtDlpCookies('');
      setStatus({ msg: '设置已保存', type: 'ok' });
    } catch (err: any) {
      setStatus({ msg: err.message || '保存失败', type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto px-5 sm:px-8 py-8 sm:py-10">
      <div className="max-w-4xl w-full mx-auto">
        <header>
          <span className="kicker" style={{ color: 'var(--accent)' }}>设置 · Preferences</span>
          <h2 className="serif-display text-[26px] mt-1.5" style={{ color: 'var(--ink)' }}>设置</h2>
          <p className="text-[13px] mt-2" style={{ color: 'var(--stone)' }}>
            配置收藏偏好、平台 Cookies 与 Obsidian 集成。
          </p>
        </header>

        {configError && (
          <div
            className="mt-6 px-4 py-3 text-xs flex flex-wrap items-center gap-2"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--hairline)',
              borderLeft: '3px solid var(--brand-error)',
              borderRadius: 'var(--radius-xs)',
              color: 'var(--brand-error)',
            }}
          >
            <span className="leading-relaxed">配置加载失败：{configError}。为避免用默认值覆盖已保存的设置，保存已暂时禁用。</span>
            <button
              type="button"
              onClick={() => { setStatus(null); void loadConfig(); }}
              className="px-2.5 py-1 font-medium transition-colors"
              style={{ background: 'transparent', color: 'var(--ink)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
            >
              重试加载
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-6">
          {/* General */}
          <div className="p-5 flex flex-col gap-4" style={cardStyle}>
            <div className="flex items-center gap-3">
              <SectionMark letter="通" tone="var(--brand-green-deep)" />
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

            <div className="border-t pt-4" style={{ borderColor: 'var(--hairline-soft)' }}>
              <div className="flex items-center justify-between gap-2 flex-wrap mb-1">
                <label style={labelStyle}>yt-dlp Cookies（B站高清下载 / 抖音 / 小红书等）</label>
                <button
                  type="button"
                  onClick={handleCopyBiliScript}
                  className="text-xs px-2.5 py-1 font-medium transition-colors"
                  style={{ color: 'var(--brand-tag)', background: 'transparent', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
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
                    className="text-xs px-2 py-1 font-medium transition-colors"
                    style={{ color: 'var(--brand-error)', background: 'transparent', border: '1px solid rgba(168,52,44,0.25)', borderRadius: 'var(--radius-xs)' }}
                  >
                    清空 Cookies
                  </button>
                )}
              </div>
              <div className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--stone)' }}>
                <b style={{ color: 'var(--ink)' }}>一键提取：</b>点「复制 B站提取脚本」→ 打开 <b style={{ color: 'var(--ink)' }}>bilibili.com</b> 并按 <b style={{ color: 'var(--ink)' }}>F12</b> → 切到 <b style={{ color: 'var(--ink)' }}>Console</b>（控制台）→ 粘贴运行 → 自动复制 → 回到本页粘贴到上方输入框即可。
              </div>
              <div className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--stone)' }}>
                脚本会提取 <span style={{ color: 'var(--brand-tag)', fontFamily: '"Geist Mono", monospace' }}>SESSDATA</span> 等 B站 cookies，用于解锁 <b style={{ color: 'var(--ink)' }}>1080p 高清下载</b>（未登录时自动降级到 360p）。也可手动复制：浏览器登录 bilibili.com → F12 → Application → Cookies → 复制 bilibili.com 下的整段 cookies。
              </div>
              <div
                className="mt-2 px-3 py-2 text-xs leading-relaxed"
                style={{ background: 'var(--surface)', border: '1px solid var(--hairline-soft)', borderRadius: 'var(--radius-xs)', color: 'var(--steel)' }}
              >
                粘贴内容需包含类似下面格式的一行（Netscape cookies.txt 或 header 格式均可，可直接整段粘贴）：
                <div
                  className="mt-1 px-2 py-1 overflow-x-auto whitespace-pre"
                  style={{ background: 'var(--canvas)', border: '1px solid var(--hairline-soft)', fontFamily: '"Geist Mono", monospace', fontSize: 11, borderRadius: 2 }}
                >
                  bilibili.com&#9;TRUE&#9;/&#9;FALSE&#9;2147483647&#9;SESSDATA&#9;你的SESSDATA值
                </div>
                或：<span style={{ fontFamily: '"Geist Mono", monospace' }}>SESSDATA=你的SESSDATA值; bili_jct=...</span>
              </div>
            </div>
          </div>

          {/* Obsidian */}
          <div className="p-5 flex flex-col gap-4" style={cardStyle}>
            <div className="flex items-center gap-3">
              <SectionMark letter="O" tone="var(--accent)" />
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
              <p className="text-xs mt-1.5 leading-relaxed" style={{ color: 'var(--stone)' }}>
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
          <div className="p-5 flex flex-col gap-4" style={cardStyle}>
            <div className="flex items-center gap-3">
              <SectionMark letter="A" tone="var(--brand-warn)" />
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
                  className="text-xs px-2.5 py-1 font-medium transition-colors"
                  style={{ background: 'transparent', color: 'var(--brand-warn)', border: '1px solid rgba(168,106,28,0.35)', borderRadius: 'var(--radius-xs)' }}
                >
                  {apiTokenSet ? '重新生成 Token' : '生成 Token'}
                </button>
              </div>
              {apiToken && (
                <div className="mt-2 flex items-center gap-2">
                  <code
                    className="flex-1 truncate px-3 py-2 text-xs"
                    style={{ background: 'var(--surface)', border: '1px solid var(--hairline-soft)', borderRadius: 'var(--radius-xs)', fontFamily: '"Geist Mono", monospace', color: 'var(--ink)' }}
                  >
                    {apiToken}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyToken}
                    className="text-xs px-2.5 py-1 font-medium transition-colors"
                    style={{ color: 'var(--brand-tag)', background: 'transparent', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-xs)' }}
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

        <div className="flex justify-end items-center gap-3 mt-8 pt-5 border-t" style={{ borderColor: 'var(--hairline)' }}>
          {status && (
            <span
              className="text-xs px-3 py-1.5"
              style={{
                background:
                  status.type === 'ok'
                    ? 'rgba(63,107,82,0.08)'
                    : status.type === 'error'
                      ? 'rgba(168,52,44,0.08)'
                      : 'var(--surface)',
                color:
                  status.type === 'ok'
                    ? 'var(--brand-green-deep)'
                    : status.type === 'error'
                      ? 'var(--brand-error)'
                      : 'var(--brand-tag)',
                border: `1px solid ${
                  status.type === 'ok'
                    ? 'rgba(63,107,82,0.25)'
                    : status.type === 'error'
                      ? 'rgba(168,52,44,0.25)'
                      : 'var(--hairline)'
                }`,
                borderRadius: 'var(--radius-xs)',
              }}
            >
              {status.msg}
            </span>
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !!configError}
            className="flex items-center gap-2 px-5 py-2.5 text-sm font-medium tracking-wide transition-opacity disabled:opacity-60 disabled:cursor-not-allowed"
            style={{
              background: 'var(--primary)',
              color: 'var(--on-primary)',
              border: '1px solid var(--primary)',
              borderRadius: 'var(--radius-xs)',
            }}
          >
            <Save className="w-4 h-4" />
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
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
