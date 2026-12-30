import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Check,
  CircleAlert,
  Coffee,
  Globe2,
  Package,
  Rocket,
  Search,
  Upload,
  Wand2,
  Wrench,
} from 'lucide-react';
import {
  api,
  errorMessage,
  type DownloadableType,
  type Server,
  type VersionEntry,
  type VersionList,
  type WorldTemplate,
} from '../api';
import { useResource } from '../hooks';
import { Badge, Button, Field, LoadingBlock, Notice, Toggle, useToast } from '../ui';

interface TypeInfo {
  id: DownloadableType | 'custom';
  label: string;
  tagline: string;
  kind: string;
  icon: typeof Package;
}

const TYPES: TypeInfo[] = [
  { id: 'paper', label: 'Paper', tagline: 'Fast and stable. Supports Bukkit, Spigot and Paper plugins.', kind: 'Plugins', icon: Package },
  { id: 'vanilla', label: 'Vanilla', tagline: 'The official Minecraft server from Mojang. No plugins or mods.', kind: 'Official', icon: Box },
  { id: 'purpur', label: 'Purpur', tagline: 'Paper-based with extra gameplay tweaks. Supports plugins.', kind: 'Plugins', icon: Wand2 },
  { id: 'fabric', label: 'Fabric', tagline: 'Lightweight mod loader for Fabric mods.', kind: 'Mods', icon: Wrench },
  { id: 'forge', label: 'Forge', tagline: 'The classic mod loader for Forge mods.', kind: 'Mods', icon: Wrench },
  { id: 'neoforge', label: 'NeoForge', tagline: 'Modern mod loader for Minecraft 1.20.1 and newer.', kind: 'Mods', icon: Wrench },
  { id: 'custom', label: 'Custom JAR', tagline: 'Upload your own server .jar and choose the Java version.', kind: 'Upload', icon: Upload },
];

const JAVA_CHOICES = [8, 16, 17, 21, 25];
const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'];
const GAMEMODES = ['survival', 'creative', 'adventure', 'spectator'];
const WORLD_TYPES: Array<{ id: string; label: string; hint: string }> = [
  { id: 'normal', label: 'Normal', hint: 'A standard world with all biomes.' },
  { id: 'superflat', label: 'Superflat (custom layers)', hint: 'Flat world built from the layers you choose below.' },
  { id: 'flat', label: 'Flat (default)', hint: 'Classic flat world with the default preset.' },
];
const DEFAULT_LAYERS = 'bedrock:1, dirt:2, grass_block:1';

function formatRelease(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function CreateServerPage() {
  const navigate = useNavigate();
  const toast = useToast();

  useEffect(() => {
    document.title = 'New Server · RealmPanel';
    return () => {
      document.title = 'RealmPanel';
    };
  }, []);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [type, setType] = useState<TypeInfo['id'] | null>(null);
  const [snapshots, setSnapshots] = useState(false);
  const [search, setSearch] = useState('');
  const [mcVersion, setMcVersion] = useState('');
  const [loaderVersion, setLoaderVersion] = useState('');
  const [jarFile, setJarFile] = useState<File | null>(null);
  const [customJava, setCustomJava] = useState<number>(21);
  const [customMc, setCustomMc] = useState('');

  // Configuration
  const [name, setName] = useState('');
  const [ramMb, setRamMb] = useState(2048);
  const [port, setPort] = useState('');
  const [suggesting, setSuggesting] = useState(false);
  const [maxPlayers, setMaxPlayers] = useState(20);
  const [motd, setMotd] = useState('A RealmPanel Minecraft Server');
  const [onlineMode, setOnlineMode] = useState(true);
  const [difficulty, setDifficulty] = useState('normal');
  const [gamemode, setGamemode] = useState('survival');
  const [worldType, setWorldType] = useState('normal');
  const [flatLayers, setFlatLayers] = useState(DEFAULT_LAYERS);
  const [templateId, setTemplateId] = useState('');
  const [seed, setSeed] = useState('');

  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isCustom = type === 'custom';
  const downloadable = type !== null && type !== 'custom' ? (type as DownloadableType) : null;

  const versionsRes = useResource<VersionList>(
    () => api.get<VersionList>('/api/versions', { type: downloadable ?? 'paper', snapshots: snapshots ? 1 : 0 }),
    [downloadable, snapshots],
    { enabled: downloadable !== null && step >= 2 },
  );
  const versions = versionsRes.data?.versions ?? [];

  const templatesRes = useResource<{ templates: WorldTemplate[] }>(() => api.get<{ templates: WorldTemplate[] }>('/api/world-templates'), [], { enabled: step === 3 });
  const templates = templatesRes.data?.templates ?? [];

  const chooseTemplate = (id: string) => {
    setTemplateId(id);
    const t = templates.find((x) => x.id === id);
    if (t) {
      setWorldType(t.worldType ?? t.world_type ?? 'normal');
      setFlatLayers(t.flatLayers ?? t.flat_layers ?? DEFAULT_LAYERS);
      if (!seed.trim() && t.seed) setSeed(t.seed);
    }
  };

  // Pick the latest version automatically when a list arrives (or when the current pick vanishes after toggling snapshots).
  useEffect(() => {
    const data = versionsRes.data;
    if (!data || data.type !== downloadable) return;
    const exists = data.versions.some((v) => v.id === mcVersion);
    if (!exists) {
      const latest = data.latest ?? data.versions[0]?.id ?? '';
      setMcVersion(latest);
      const entry = data.versions.find((v) => v.id === latest);
      setLoaderVersion(entry?.loaderVersions?.[0] ?? data.latestLoader ?? '');
    }
  }, [versionsRes.data, downloadable, mcVersion]);

  useEffect(() => {
    if (step === 3 && !port) {
      void suggestPort();
    }
  }, [step]);

  const suggestPort = async () => {
    setSuggesting(true);
    try {
      const r = await api.get<{ port: number }>('/api/ports/suggest');
      setPort(String(r.port));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSuggesting(false);
    }
  };

  const selectedEntry: VersionEntry | undefined = useMemo(() => versions.find((v) => v.id === mcVersion), [versions, mcVersion]);
  const supportsSnapshots = downloadable !== null && downloadable !== 'purpur';
  const hasLoaderChoice = downloadable === 'forge' || downloadable === 'neoforge';
  const filteredVersions = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? versions.filter((v) => v.id.toLowerCase().includes(q)) : versions;
    return list.slice(0, 300);
  }, [versions, search]);

  const javaForSelection = isCustom ? customJava : selectedEntry?.java ?? 21;

  // Validation
  const nameError = !name.trim() ? 'Give your server a name' : name.trim().length > 40 ? 'Keep the name under 40 characters' : null;
  const ramError = !Number.isInteger(ramMb) || ramMb < 512 || ramMb > 65536 ? 'RAM must be a whole number between 512 and 65536 MB' : null;
  const portNum = Number(port);
  const portError = !port || !Number.isInteger(portNum) || portNum < 1024 || portNum > 65535 ? 'Port must be a whole number between 1024 and 65535' : null;
  const maxPlayersError = !Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > 500 ? 'Max players must be between 1 and 500' : null;
  const motdError = motd.length > 59 ? 'MOTD must be 59 characters or fewer' : null;
  const seedError = seed.trim().length > 40 ? 'Seed must be 40 characters or fewer' : null;
  const configValid = !nameError && !ramError && !portError && !maxPlayersError && !motdError && !seedError;

  const canContinueStep1 = type !== null;
  const canContinueStep2 = isCustom
    ? Boolean(jarFile && customJava)
    : Boolean(mcVersion && (!hasLoaderChoice || loaderVersion));

  const chooseType = (id: TypeInfo['id']) => {
    if (id === type) return;
    setType(id);
    setSearch('');
    setMcVersion('');
    setLoaderVersion('');
    setSubmitError(null);
    if (id !== 'custom') setJarFile(null);
  };

  const next = () => {
    if (step === 1 && canContinueStep1) setStep(2);
    else if (step === 2 && canContinueStep2) setStep(3);
  };

  const back = () => {
    if (submitting) return;
    if (step === 3) setStep(2);
    else if (step === 2) setStep(1);
    else navigate('/');
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!configValid || submitting || !type || !canContinueStep2) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      let created: Server;
      if (isCustom) {
        const fd = new FormData();
        fd.append('jar', jarFile as File);
        fd.append('name', name.trim());
        fd.append('mcVersion', customMc.trim());
        fd.append('javaVersion', String(customJava));
        fd.append('ramMb', String(ramMb));
        fd.append('port', String(portNum));
        fd.append('maxPlayers', String(maxPlayers));
        fd.append('motd', motd);
        fd.append('onlineMode', onlineMode ? 'true' : 'false');
        fd.append('difficulty', difficulty);
        fd.append('gamemode', gamemode);
        fd.append('worldType', worldType);
        fd.append('flatLayers', worldType === 'superflat' ? flatLayers : '');
        const r = await api.form<{ server: Server }>('/api/servers/custom', fd);
        created = r.server;
      } else {
        const r = await api.post<{ server: Server }>('/api/servers', {
          name: name.trim(),
          type: downloadable,
          mcVersion,
          loaderVersion: hasLoaderChoice ? loaderVersion : null,
          ramMb,
          port: portNum,
          maxPlayers,
          motd,
          onlineMode,
          difficulty,
          gamemode,
          worldType: worldType === 'flat' ? 'superflat' : worldType,
          flatLayers: worldType === 'superflat' ? flatLayers : null,
        });
        created = r.server;
      }
      // Save the chosen world template and/or seed right after the server row and folder exist,
      // so the installer writes them into server.properties before the world is first generated.
      const seedTrim = seed.trim();
      if (templateId || seedTrim) {
        try {
          await api.put(`/api/servers/${created.id}/world`, {
            templateId: templateId || undefined,
            worldType: templateId ? undefined : worldType === 'flat' ? 'superflat' : worldType,
            flatLayers: templateId ? undefined : worldType === 'superflat' || worldType === 'flat' ? flatLayers : null,
            seed: seedTrim || undefined,
          });
        } catch (err) {
          toast.error(`Server created, but the world settings could not be saved: ${errorMessage(err)}`);
        }
      }
      toast.success(`${created.name} is being installed. It will be ready to start in a moment!`);
      navigate(`/servers/${created.id}`, { replace: true });
    } catch (err) {
      setSubmitError(errorMessage(err));
      toast.error(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const typeInfo = TYPES.find((t) => t.id === type);

  return (
    <div className="page page-narrow">
      <div className="page-header">
        <div>
          <button type="button" className="link-back" onClick={back}>
            <ArrowLeft size={15} /> {step === 1 ? 'Back to servers' : step === 2 ? 'Choose type' : 'Choose version'}
          </button>
          <h1 className="page-title">Create a new server</h1>
          <p className="page-subtitle">Three quick steps. RealmPanel downloads and sets everything up for you.</p>
        </div>
      </div>

      <ol className="stepper" aria-label="Setup steps">
        <li className={step === 1 ? 'active' : step > 1 ? 'done' : ''}>
          <span className="stepper-dot">{step > 1 ? <Check size={14} /> : '1'}</span>
          <span>Server type</span>
        </li>
        <li className={step === 2 ? 'active' : step > 2 ? 'done' : ''}>
          <span className="stepper-dot">{step > 2 ? <Check size={14} /> : '2'}</span>
          <span>{isCustom ? 'Upload jar' : 'Version'}</span>
        </li>
        <li className={step === 3 ? 'active' : ''}>
          <span className="stepper-dot">3</span>
          <span>Setup</span>
        </li>
      </ol>

      {/* ------------------------------------------------------------ Step 1: type */}
      {step === 1 && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">What kind of server do you want?</h2>
          </div>
          <div className="card-body">
            <div className="type-grid" role="radiogroup" aria-label="Server type">
              {TYPES.map((t) => {
                const Icon = t.icon;
                const selected = type === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`type-card ${selected ? 'selected' : ''}`}
                    onClick={() => chooseType(t.id)}
                    onDoubleClick={() => {
                      chooseType(t.id);
                      setStep(2);
                    }}
                  >
                    <span className="type-card-icon">
                      <Icon size={22} />
                    </span>
                    <span className="type-card-body">
                      <span className="type-card-title">
                        {t.label}
                        <Badge tone={t.kind === 'Mods' ? 'blue' : t.kind === 'Plugins' ? 'teal' : 'slate'}>{t.kind}</Badge>
                      </span>
                      <span className="type-card-text">{t.tagline}</span>
                    </span>
                    {selected && (
                      <span className="type-card-check" aria-hidden="true">
                        <Check size={16} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="wizard-actions">
              <Button variant="outline" onClick={() => navigate('/')}>
                Cancel
              </Button>
              <Button onClick={next} disabled={!canContinueStep1} icon={<ArrowRight size={16} />}>
                Continue
              </Button>
            </div>
          </div>
        </section>
      )}

      {/* ------------------------------------------------------------ Step 2: version / jar */}
      {step === 2 && type && (
        <section className="card">
          <div className="card-header card-header-between">
            <div>
              <h2 className="card-title">{isCustom ? 'Upload your server jar' : `Choose a ${typeInfo?.label} version`}</h2>
              <p className="card-subtitle">
                {isCustom ? 'The file is stored privately in your server folder.' : downloadable ? 'Live list from the official source. Pick the latest or any older version.' : ''}
              </p>
            </div>
            {downloadable && supportsSnapshots && (
              <label className="inline-toggle">
                <Toggle checked={snapshots} onChange={setSnapshots} label="Show snapshots and pre-releases" />
                <span>Show snapshots</span>
              </label>
            )}
          </div>
          <div className="card-body stack">
            {isCustom ? (
              <>
                <div
                  className={`dropzone ${jarFile ? 'has-file' : ''}`}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files?.[0];
                    if (f) setJarFile(f);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
                  }}
                >
                  <Upload size={26} />
                  {jarFile ? (
                    <>
                      <strong>{jarFile.name}</strong>
                      <span className="muted small">{(jarFile.size / 1024 / 1024).toFixed(1)} MB — click to choose another file</span>
                    </>
                  ) : (
                    <>
                      <strong>Click to choose a .jar file</strong>
                      <span className="muted small">or drag and drop it here</span>
                    </>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".jar,application/java-archive"
                    className="sr-only"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setJarFile(f);
                      e.target.value = '';
                    }}
                  />
                </div>
                {jarFile && !/\.jar$/i.test(jarFile.name) && <Notice kind="warning">The file should end with .jar. RealmPanel only accepts Java jar archives.</Notice>}
                <div className="form-grid">
                  <Field label="Java version" htmlFor="custom-java" hint="Not sure? Java 21 works for Minecraft 1.20.5 and newer, Java 17 for 1.18–1.20.4, Java 8 for 1.16.5 and older.">
                    <select id="custom-java" className="select" value={customJava} onChange={(e) => setCustomJava(Number(e.target.value))}>
                      {JAVA_CHOICES.map((j) => (
                        <option key={j} value={j}>
                          Java {j}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Minecraft version label (optional)" htmlFor="custom-mc" hint="Only used for display, e.g. 1.20.4.">
                    <input id="custom-mc" className="input" value={customMc} onChange={(e) => setCustomMc(e.target.value)} placeholder="e.g. 1.20.4" maxLength={40} />
                  </Field>
                </div>
              </>
            ) : (
              <>
                <div className="version-toolbar">
                  <div className="search-box">
                    <Search size={16} aria-hidden="true" />
                    <input
                      className="input"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search versions, e.g. 1.21 or 1.20.4"
                      aria-label="Search versions"
                      disabled={versionsRes.loading && versions.length === 0}
                    />
                  </div>
                  <Button variant="outline" size="sm" onClick={() => void versionsRes.reload()} loading={versionsRes.loading} icon={<Wand2 size={14} />}>
                    Refresh
                  </Button>
                </div>

                {versionsRes.error && (
                  <Notice
                    kind="error"
                    action={
                      <Button size="sm" variant="outline" onClick={() => void versionsRes.reload()}>
                        Retry
                      </Button>
                    }
                  >
                    Could not load versions: {versionsRes.error}
                  </Notice>
                )}

                {versionsRes.loading && versions.length === 0 ? (
                  <LoadingBlock label="Fetching live version list…" />
                ) : (
                  <>
                    {!snapshots && supportsSnapshots && (
                      <p className="muted small">
                        Showing stable releases only{versionsRes.data?.source ? ` · source: ${versionsRes.data.source}` : ''}. Turn on “Show snapshots” to see snapshots and pre-releases.
                      </p>
                    )}
                    <div className="version-list" role="listbox" aria-label="Minecraft version">
                      {filteredVersions.length === 0 ? (
                        <div className="version-empty muted">{versionsRes.loading ? 'Loading…' : `No versions match “${search}”.`}</div>
                      ) : (
                        filteredVersions.map((v, idx) => {
                          const selected = v.id === mcVersion;
                          return (
                            <button
                              key={v.id}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              className={`version-item ${selected ? 'selected' : ''}`}
                              onClick={() => {
                                setMcVersion(v.id);
                                setLoaderVersion(v.loaderVersions?.[0] ?? versionsRes.data?.latestLoader ?? '');
                              }}
                            >
                              <span className="version-item-main">
                                <span className="version-id">{v.id}</span>
                                {idx === 0 && search === '' && !snapshots && <Badge tone="green">Latest</Badge>}
                                {!v.stable && <Badge tone="amber">Snapshot</Badge>}
                              </span>
                              <span className="version-item-meta">
                                <span className="muted small">{formatRelease(v.releaseTime)}</span>
                                <Badge tone="slate">
                                  <Coffee size={11} /> Java {v.java}
                                </Badge>
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                    {versions.filter((v) => (!search.trim() || v.id.toLowerCase().includes(search.trim().toLowerCase()))).length > filteredVersions.length && (
                      <p className="muted small">Showing the first {filteredVersions.length} matches. Type in the search box to narrow the list.</p>
                    )}
                  </>
                )}

                {hasLoaderChoice && mcVersion && (
                  <Field
                    label={`${typeInfo?.label} loader version`}
                    htmlFor="loader-version"
                    hint="The newest loader is recommended unless you need a specific mod version."
                  >
                    <select id="loader-version" className="select" value={loaderVersion} onChange={(e) => setLoaderVersion(e.target.value)}>
                      {(selectedEntry?.loaderVersions ?? []).map((l) => (
                        <option key={l} value={l}>
                          {l}
                          {l === selectedEntry?.loaderVersions?.[0] ? ' (newest)' : ''}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}

                {mcVersion && (
                  <div className="selection-summary">
                    <Rocket size={16} />
                    <span>
                      You selected <strong>{typeInfo?.label} {mcVersion}</strong>
                      {hasLoaderChoice && loaderVersion ? ` with loader ${loaderVersion}` : ''} · Java {javaForSelection}
                    </span>
                  </div>
                )}
              </>
            )}

            <div className="wizard-actions">
              <Button variant="outline" onClick={back}>
                <ArrowLeft size={16} /> Back
              </Button>
              <Button onClick={next} disabled={!canContinueStep2} icon={<ArrowRight size={16} />}>
                Continue
              </Button>
            </div>
          </div>
        </section>
      )}

      {/* ------------------------------------------------------------ Step 3: config */}
      {step === 3 && type && (
        <form className="card" onSubmit={(e) => void submit(e)} noValidate>
          <div className="card-header">
            <h2 className="card-title">Set up your server</h2>
            <p className="card-subtitle">
              {typeInfo?.label} {isCustom ? (customMc || 'custom jar') : mcVersion} · Java {javaForSelection}
            </p>
          </div>
          <div className="card-body stack">
            {submitError && <Notice kind="error">{submitError}</Notice>}

            <div className="form-grid">
              <Field label="Server name" htmlFor="srv-name" error={touched ? nameError : null} hint="Shown in the panel and as the container name.">
                <input id="srv-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Survival with friends" maxLength={60} autoFocus />
              </Field>
              <Field
                label="Server port"
                htmlFor="srv-port"
                error={touched ? portError : null}
                hint="Players connect to your server's IP on this port. Default is 25565."
              >
                <div className="input-with-btn">
                  <input id="srv-port" className="input" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, ''))} placeholder="25565" maxLength={5} />
                  <Button variant="outline" onClick={() => void suggestPort()} loading={suggesting}>
                    Find free port
                  </Button>
                </div>
              </Field>
            </div>

            <div className="form-grid">
              <Field label="Memory (RAM)" htmlFor="srv-ram" error={touched ? ramError : null} hint="Between 512 and 65536 MB. 2048 MB (2 GB) is enough for a few friends; 4096 MB or more for modpacks.">
                <div className="ram-row">
                  <input
                    type="range"
                    min={512}
                    max={16384}
                    step={256}
                    value={Math.min(Math.max(ramMb || 512, 512), 16384)}
                    onChange={(e) => setRamMb(Number(e.target.value))}
                    aria-label="Memory slider"
                    className="range"
                  />
                  <div className="input-unit">
                    <input id="srv-ram" className="input" inputMode="numeric" value={Number.isFinite(ramMb) ? ramMb : ''} onChange={(e) => setRamMb(Number(e.target.value.replace(/[^\d]/g, '')))} maxLength={5} />
                    <span className="unit">MB</span>
                  </div>
                </div>
              </Field>
              <Field label="Max players" htmlFor="srv-max" error={touched ? maxPlayersError : null} hint="1–500 players.">
                <input id="srv-max" className="input" inputMode="numeric" value={Number.isFinite(maxPlayers) ? maxPlayers : ''} onChange={(e) => setMaxPlayers(Number(e.target.value.replace(/[^\d]/g, '')))} maxLength={3} />
              </Field>
            </div>

            <Field label="Message of the day (MOTD)" htmlFor="srv-motd" error={touched ? motdError : null} hint={`${motd.length}/59 characters. Shown in the Minecraft server list.`}>
              <input id="srv-motd" className="input" value={motd} onChange={(e) => setMotd(e.target.value)} maxLength={80} />
            </Field>

            <div className="form-grid">
              <Field label="Difficulty" htmlFor="srv-difficulty">
                <select id="srv-difficulty" className="select" value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
                  {DIFFICULTIES.map((d) => (
                    <option key={d} value={d}>
                      {d[0]!.toUpperCase() + d.slice(1)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Game mode" htmlFor="srv-gamemode">
                <select id="srv-gamemode" className="select" value={gamemode} onChange={(e) => setGamemode(e.target.value)}>
                  {GAMEMODES.map((g) => (
                    <option key={g} value={g}>
                      {g[0]!.toUpperCase() + g.slice(1)}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="form-grid">
              <Field
                label="World template"
                htmlFor="srv-template"
                hint="Start from a ready-made template (normal world, flat worlds like desert, snow, stone or water) or pick “Custom world” and choose below."
              >
                <select id="srv-template" className="select" value={templateId} onChange={(e) => chooseTemplate(e.target.value)}>
                  <option value="">Custom world — choose the settings below</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.builtin ? ' (built-in)' : ''}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="World seed (optional)" htmlFor="srv-seed" error={touched ? seedError : null} hint="Leave empty for a random world. The same seed always creates the same terrain.">
                <input id="srv-seed" className="input mono" value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="e.g. 123456789 or my-world" maxLength={40} spellCheck={false} />
              </Field>
            </div>

            {templateId && (
              <Notice kind="info">
                <span className="row" style={{ gap: 6 }}>
                  <Globe2 size={14} /> Using template “{templates.find((t) => t.id === templateId)?.name}”
                  {templates.find((t) => t.id === templateId)?.description ? ` — ${templates.find((t) => t.id === templateId)?.description}` : ''}.
                </span>
              </Notice>
            )}

            <div className="form-grid">
              <Field label="World type" htmlFor="srv-world" hint={WORLD_TYPES.find((w) => w.id === worldType)?.hint}>
                <select
                  id="srv-world"
                  className="select"
                  value={worldType}
                  onChange={(e) => {
                    setWorldType(e.target.value);
                    setTemplateId('');
                  }}
                >
                  {WORLD_TYPES.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Online mode (Mojang account check)" htmlFor="srv-online" hint={onlineMode ? 'Only players with a genuine Minecraft account can join.' : 'Anyone can join with any username. Use only for private testing or proxy setups.'}>
                <div className="toggle-line">
                  <Toggle checked={onlineMode} onChange={setOnlineMode} label="Online mode" />
                  <span>{onlineMode ? 'On — premium accounts only' : 'Off — cracked / offline clients allowed'}</span>
                </div>
              </Field>
            </div>

            {worldType === 'superflat' && (
              <Field
                label="Superflat layers"
                htmlFor="srv-layers"
                hint="Bottom to top. Use block:height, or block*height. Example: bedrock:1, dirt:2, grass_block:1"
                error={touched && !flatLayers.trim() ? 'Enter at least one layer' : null}
              >
                <input
                  id="srv-layers"
                  className="input mono"
                  value={flatLayers}
                  onChange={(e) => {
                    setFlatLayers(e.target.value);
                    setTemplateId('');
                  }}
                  placeholder={DEFAULT_LAYERS}
                  maxLength={500}
                />
              </Field>
            )}

            {!onlineMode && (
              <Notice kind="warning">
                Online mode is off. Player skins and UUIDs will not come from Mojang, and the server will accept unverified usernames. You can switch this on later in Properties.
              </Notice>
            )}

            <div className="review-box">
              <div className="review-row">
                <span className="muted">Software</span>
                <span>
                  {typeInfo?.label} {isCustom ? customMc || '(custom jar)' : mcVersion}
                  {hasLoaderChoice && loaderVersion ? ` · loader ${loaderVersion}` : ''}
                </span>
              </div>
              <div className="review-row">
                <span className="muted">Java runtime</span>
                <span>Java {javaForSelection} (installed automatically in a container)</span>
              </div>
              <div className="review-row">
                <span className="muted">Resources</span>
                <span>
                  {Number.isFinite(ramMb) ? ramMb : 0} MB RAM · port {port || '—'} · up to {Number.isFinite(maxPlayers) ? maxPlayers : 0} players
                </span>
              </div>
              <div className="review-row">
                <span className="muted">World</span>
                <span>
                  {templateId ? `${templates.find((t) => t.id === templateId)?.name ?? 'Template'} (template)` : WORLD_TYPES.find((w) => w.id === worldType)?.label} · {difficulty} · {gamemode}
                  {seed.trim() ? ` · seed ${seed.trim()}` : ''}
                </span>
              </div>
            </div>

            <div className="wizard-actions">
              <Button variant="outline" onClick={back} disabled={submitting}>
                <ArrowLeft size={16} /> Back
              </Button>
              <Button type="submit" loading={submitting} disabled={!configValid} icon={<Rocket size={16} />}>
                {submitting ? 'Creating server…' : 'Create server'}
              </Button>
            </div>
            {touched && !configValid && (
              <p className="error-text">
                <CircleAlert size={14} /> Please fix the highlighted fields above.
              </p>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
