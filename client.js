window.__ModuleLoader__.load({
  id: '@local/backup-manager',
  factory(require) {
    'use strict'

    const React = require('react')
    const h = React.createElement

    const API = '/plugins/backup-manager'
    const NS = 'backupManager'
    const PANEL_ID = 'backup-manager'
    const STYLE_ID = 'dbm-backup-manager-style'
    const MAX_UPLOAD_BYTES = 64 * 1024 * 1024
    const POLL_ACTIVE_MS = 1500
    const POLL_WATCH_MS = 4000
    const DEFAULT_SCHEDULE = { kind: 'manual' }

    const zh = {
      'panel.title': '备份管理',
      'panel.subtitle': '把本地目录打包上传到 WebDAV，浏览/下载/删除远端文件并恢复备份',
      'panel.refresh': '刷新',
      'conn.unconfigured': '未配置',
      'conn.configured': '凭据已配置（未测试）',
      'conn.connected': '已连接',
      'conn.failed': '连接失败',
      'conn.testing': '正在测试…',
      'card.connection': '连接设置',
      'card.backup': '备份任务',
      'card.remote': '远程文件',
      'card.jobs': '运行记录',
      'field.url': 'WebDAV 地址',
      'field.username': '用户名',
      'field.password': '密码（留空表示不修改）',
      'field.clearPassword': '清除密码',
      'field.basePath': '初始路径',
      'field.trustAllCerts': '信任所有 HTTPS 证书',
      'field.autoBackup': '自动备份',
      'field.debounceSeconds': '静默秒数',
      'field.name': '任务名称',
      'field.sources': '备份目录（每行一个）',
      'field.excludes': '排除规则（每行一条）',
      'field.remoteDir': '远端目录',
      'field.keep': '保留份数',
      'field.targetDir': '恢复到本机目录',
      'field.overwrite': '目标非空时覆盖',
      'btn.test': '测试连接',
      'btn.save': '保存设置',
      'btn.saveJob': '保存任务',
      'btn.backup': '立即备份',
      'btn.restore': '确认恢复',
      'btn.refreshRemote': '刷新列表',
      'btn.mkdir': '新建文件夹',
      'btn.upload': '上传文件',
      'btn.download': '下载',
      'btn.restoreHere': '恢复到这里',
      'btn.delete': '删除',
      'btn.confirmDelete': '确认删除',
      'btn.cancel': '取消',
      'btn.back': '返回上级',
      'btn.savedBackup': '备份',
      'btn.savedDelete': '删除任务',
      'btn.autoBackupOn': '开启自动备份',
      'btn.autoBackupOff': '关闭自动备份',
      'busy.saving': '保存中…',
      'busy.savingJob': '保存任务中…',
      'busy.watch': '保存自动备份中…',
      'busy.backing': '正在备份…',
      'busy.restoring': '恢复中…',
      'busy.uploading': '上传中…',
      'busy.deleting': '删除中…',
      'busy.loading': '读取中…',
      'notice.saved': '设置已保存',
      'notice.passwordCleared': '密码已清除',
      'notice.tested': '连接正常（{ms} 毫秒）',
      'notice.backupStarted': '备份已开始：{name}',
      'notice.restored': '恢复任务已开始',
      'notice.uploaded': '已上传：{name}',
      'notice.mkdir': '文件夹已创建',
      'notice.deleted': '已删除：{name}',
      'notice.jobDeleted': '任务已删除',
      'notice.jobSaved': '备份任务已保存',
      'notice.watchEnabled': '已开启自动备份',
      'notice.watchDisabled': '已关闭自动备份',
      'notice.notice': '已恢复目标目录，请在“备份任务”卡中确认后执行。',
      'error.prefix': '操作失败：',
      'error.notConfigured': '请先填写 WebDAV 地址并保存，再测试连接或备份。',
      'error.noSources': '请至少填写一个备份目录。',
      'error.tooLarge': '文件超过 64 MB，无法上传。',
      'error.noName': '请输入文件夹名称。',
      'error.noJobName': '请输入任务名称。',
      'error.watchRange': '静默秒数必须是 1 到 3600 之间的整数。',
      'empty.savedJobs': '还没有保存的备份任务。在上方填写目录、名称与排除规则后点“保存任务”，保存的任务会显示在这里。',
      'empty.remote': '这个目录是空的。可以上传文件，或创建子文件夹。',
      'empty.jobs': '还没有运行记录。执行一次备份或恢复后，进度与结果会显示在这里。',
      'hint.password': '密码保存在系统凭据库，不会写入设置文件；留空表示保持不变。',
      'hint.remote': '点击目录名进入，点击“返回上级”回到父目录；删除文件或目录需要二次确认。',
      'hint.restore': '点文件的“恢复到这里”后，会填入下面的目标目录，确认后开始恢复。',
      'hint.watch': '自动备份仅在 DSH 运行时监视；排除规则命中的文件或目录变化不会触发备份。',
      'label.sourcesCount': '{count} 个目录',
      'label.size': '{bytes} 字节',
      'label.files': '{count} 个文件',
      'label.elapsed': '耗时 {ms}',
      'label.folder': '文件夹',
      'state.running': '运行中',
      'state.done': '已完成',
      'state.failed': '失败',
      'state.canceled': '已取消',
      'watch.state.off': '自动备份已关闭',
      'watch.state.on': '自动备份已启用',
      'watch.state.notWatching': '监视器未运行（目录无效或启动失败）',
      'watch.state.watching': '监视中',
      'watch.state.pending': '有待备份',
      'watch.state.error': '自动备份异常',
      'watch.lastChange': '最近变更：{time}',
      'watch.lastBackup': '最近备份：{time}',
      'unit.seconds': '{n} 秒',
      'unit.minutes': '{n} 分钟',
      'unit.hours': '{n} 小时',
      'select.job': '选择已保存任务',
      'select.custom': '自定义（手动填写）',
    }

    const en = {
      'panel.title': 'Backup Manager',
      'panel.subtitle': 'Archive local folders to WebDAV, browse/download/delete remote files and restore backups',
      'panel.refresh': 'Refresh',
      'conn.unconfigured': 'Not configured',
      'conn.configured': 'Credentials configured (not tested)',
      'conn.connected': 'Connected',
      'conn.failed': 'Failed',
      'conn.testing': 'Testing…',
      'card.connection': 'Connection',
      'card.backup': 'Backup jobs',
      'card.remote': 'Remote files',
      'card.jobs': 'Run history',
      'field.url': 'WebDAV URL',
      'field.username': 'Username',
      'field.password': 'Password (leave empty to keep)',
      'field.clearPassword': 'Clear password',
      'field.basePath': 'Base path',
      'field.trustAllCerts': 'Trust all HTTPS certificates',
      'field.autoBackup': 'Auto backup',
      'field.debounceSeconds': 'Quiet period (seconds)',
      'field.name': 'Job name',
      'field.sources': 'Source directories (one per line)',
      'field.excludes': 'Exclude rules (one per line)',
      'field.remoteDir': 'Remote directory',
      'field.keep': 'Copies to keep',
      'field.targetDir': 'Restore target directory',
      'field.overwrite': 'Overwrite non-empty target',
      'btn.test': 'Test connection',
      'btn.save': 'Save settings',
      'btn.saveJob': 'Save job',
      'btn.backup': 'Back up now',
      'btn.restore': 'Confirm restore',
      'btn.refreshRemote': 'Refresh list',
      'btn.mkdir': 'New folder',
      'btn.upload': 'Upload file',
      'btn.download': 'Download',
      'btn.restoreHere': 'Restore here',
      'btn.delete': 'Delete',
      'btn.confirmDelete': 'Confirm delete',
      'btn.cancel': 'Cancel',
      'btn.back': 'Go up',
      'btn.savedBackup': 'Backup',
      'btn.savedDelete': 'Delete job',
      'btn.autoBackupOn': 'Turn auto backup on',
      'btn.autoBackupOff': 'Turn auto backup off',
      'busy.saving': 'Saving…',
      'busy.savingJob': 'Saving job…',
      'busy.watch': 'Saving auto backup…',
      'busy.backing': 'Backing up…',
      'busy.restoring': 'Restoring…',
      'busy.uploading': 'Uploading…',
      'busy.deleting': 'Deleting…',
      'busy.loading': 'Loading…',
      'notice.saved': 'Settings saved',
      'notice.passwordCleared': 'Password cleared',
      'notice.tested': 'Connection OK ({ms} ms)',
      'notice.backupStarted': 'Backup started: {name}',
      'notice.restored': 'Restore job started',
      'notice.uploaded': 'Uploaded: {name}',
      'notice.mkdir': 'Folder created',
      'notice.deleted': 'Deleted: {name}',
      'notice.jobDeleted': 'Job deleted',
      'notice.jobSaved': 'Backup job saved',
      'notice.watchEnabled': 'Auto backup enabled',
      'notice.watchDisabled': 'Auto backup disabled',
      'notice.notice': 'Restore target filled in; confirm in the Backup jobs card to start.',
      'error.prefix': 'Failed: ',
      'error.notConfigured': 'Set the WebDAV URL and save before testing the connection or backing up.',
      'error.noSources': 'Enter at least one source directory.',
      'error.tooLarge': 'File exceeds 64 MB and cannot be uploaded.',
      'error.noName': 'Enter a folder name.',
      'error.noJobName': 'Enter a job name.',
      'error.watchRange': 'Quiet period must be an integer from 1 to 3600.',
      'empty.savedJobs': 'No saved jobs yet. Fill in directories, a name and exclude rules above, then tap Save job; saved jobs appear here.',
      'empty.remote': 'This directory is empty. Upload a file or create a subfolder.',
      'empty.jobs': 'No run history yet. Progress and results appear here after a backup or restore.',
      'hint.password': 'The password is stored in the system credential store, never in the settings file; leave empty to keep it.',
      'hint.remote': 'Tap a directory to enter it, and Go up to return; deleting needs a second confirmation.',
      'hint.restore': 'Tap Restore here on a file to fill in the target directory below, then confirm to start.',
      'hint.watch': 'Auto backup watches changes only while DSH is running; changes to files or folders matched by exclude rules do not trigger a backup.',
      'label.sourcesCount': '{count} directories',
      'label.size': '{bytes} bytes',
      'label.files': '{count} files',
      'label.elapsed': '{ms} elapsed',
      'label.folder': 'Folder',
      'state.running': 'Running',
      'state.done': 'Done',
      'state.failed': 'Failed',
      'state.canceled': 'Canceled',
      'watch.state.off': 'Auto backup off',
      'watch.state.on': 'Auto backup on',
      'watch.state.notWatching': 'Watcher not running (invalid directory or failed to start)',
      'watch.state.watching': 'Watching',
      'watch.state.pending': 'Backup pending',
      'watch.state.error': 'Auto backup error',
      'watch.lastChange': 'Last change: {time}',
      'watch.lastBackup': 'Last backup: {time}',
      'unit.seconds': '{n}s',
      'unit.minutes': '{n}m',
      'unit.hours': '{n}h',
      'select.job': 'Choose a saved job',
      'select.custom': 'Custom (fill in manually)',
    }

    // ---------------------------------------------------------------- store

    const state = {
      loading: false,
      data: null,
      error: '',
      notice: '',
      noticeEpoch: 0,
      busy: '',
      connection: 'unconfigured',
      testInfo: null,
      remotePath: '/',
      connectionTested: false,
      confirmDelete: null,
      confirmJobDelete: '',
      restoreTarget: '',
      restorePath: '',
      restoreOverwrite: false,
      mkdirOpen: false,
      mkdirValue: '',
      form: {
        url: '', username: '', password: '', basePath: '', trustAllCerts: true,
        jobId: '', name: '', sources: '', excludes: '', remoteDir: '', keep: 5,
        watchEnabled: false, watchDebounceSeconds: 60,
      },
      pollTimer: null,
      noticeTimer: null,
    }

    const listeners = new Set()
    const emit = () => {
      for (const listener of Array.from(listeners)) listener()
    }
    const patch = (next) => {
      Object.assign(state, next)
      emit()
    }

    function useStore() {
      const [, force] = React.useReducer((value) => value + 1, 0)
      React.useEffect(() => {
        listeners.add(force)
        return () => {
          listeners.delete(force)
        }
      }, [])
      return state
    }

    // ------------------------------------------------------------------ api

    async function request(route, body) {
      const response = await fetch(API + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const text = await response.text()
      let payload = null
      try {
        payload = text === '' ? null : JSON.parse(text)
      } catch {
        payload = null
      }
      if (!response.ok || (payload !== null && payload.ok === false)) {
        const error = new Error(payload && payload.error ? payload.error : 'HTTP ' + response.status)
        error.code = payload && payload.code ? payload.code : ''
        throw error
      }
      return payload === null ? {} : payload
    }

    const message = (t, error) => t('error.prefix') + (error && error.message ? error.message : String(error))

    function flash(t, text) {
      if (state.noticeTimer !== null) clearTimeout(state.noticeTimer)
      const timer = setTimeout(() => {
        if (state.noticeTimer === timer) patch({ notice: '', noticeTimer: null })
      }, 3000)
      patch({ notice: text, noticeTimer: timer, noticeEpoch: state.noticeEpoch + 1 })
    }

    function isRunning(data) {
      if (!data) return false
      if (data.active && data.active.jobId) return true
      return Array.isArray(data.jobs) && data.jobs.some((job) => job.state === 'running')
    }

    function stopPolling() {
      if (state.pollTimer !== null) {
        clearInterval(state.pollTimer)
        patch({ pollTimer: null })
      }
    }

    function mergeStateData(data) {
      if (!data) return data
      const previous = state.data
      const remote = previous && previous.remote && Array.isArray(previous.remote.entries)
        ? previous.remote
        : data.remote
      return { ...data, remote }
    }

    function pollingInterval(data) {
      if (isRunning(data)) return POLL_ACTIVE_MS
      return hasActiveWatcher(data) ? POLL_WATCH_MS : 0
    }

    function startPolling(t, interval) {
      if (state.pollTimer !== null) return
      const delay = Number.isInteger(interval) && interval > 0 ? interval : POLL_ACTIVE_MS
      const timer = setInterval(() => {
        void request('/state').then((data) => {
          const merged = mergeStateData(data)
          patch({ data: merged, connection: connectionOf(merged) })
          const next = pollingInterval(data)
          if (next === 0) stopPolling()
          else if (next !== delay) {
            stopPolling()
            startPolling(t, next)
          }
        }).catch(() => {
          // A transient poll failure leaves the current view intact.
        })
      }, delay)
      patch({ pollTimer: timer })
    }

    function connectionOf(data) {
      if (!data || !data.settings || !data.settings.password) return 'unconfigured'
      if (!data.settings.password.configured) return 'unconfigured'
      return state.connectionTested && state.connection !== 'failed' ? 'connected' : 'configured'
    }

    function hasActiveWatcher(data) {
      return Array.isArray(data && data.watchers) && data.watchers.some((watcher) => watcher && watcher.enabled === true)
    }

    function watcherOf(jobId) {
      const watchers = (state.data && state.data.watchers) || []
      return watchers.find((watcher) => watcher && (watcher.jobId || watcher.jobId === '') === jobId) || null
    }

    function normalizeWatch(value) {
      const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
      const seconds = Number(source.debounceSeconds)
      return {
        enabled: source.enabled === true,
        debounceSeconds: Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600
          ? seconds
          : 60,
      }
    }

    function normalizeSchedule(value) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const kind = String(value.kind || 'manual')
        if (kind === 'daily') return { kind: 'daily', at: String(value.at || '00:00') }
        if (kind === 'interval') {
          const minutes = Number(value.minutes)
          return {
            kind: 'interval',
            minutes: Number.isInteger(minutes) && minutes >= 1 && minutes <= 525600 ? minutes : 1440,
          }
        }
      }
      return { ...DEFAULT_SCHEDULE }
    }

    async function load(t, quiet) {
      if (!quiet) patch({ loading: true, error: '' })
      try {
        const data = await request('/state')
        const merged = mergeStateData(data)
        patch({ loading: false, data: merged, connection: connectionOf(merged) })
        const next = pollingInterval(data)
        if (next === 0) stopPolling()
        else startPolling(t, next)
      } catch (error) {
        patch({ loading: false, error: message(t, error) })
      }
    }

    async function loadRemote(t, target) {
      const pathValue = target === undefined ? state.remotePath : target
      patch({ busy: 'remote', error: '' })
      try {
        const result = await request('/remote?path=' + encodeURIComponent(pathValue))
        patch({ busy: '', remotePath: result.path || pathValue, data: { ...state.data, remote: result } })
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    function applySettings(data) {
      if (!data || !data.settings) return
      const remote = data.settings.remote || {}
      const form = { ...state.form }
      form.url = remote.url || ''
      form.username = remote.username || ''
      form.basePath = remote.basePath || ''
      form.trustAllCerts = remote.trustAllCerts !== false
      form.password = ''
      const defaults = data.settings.defaults || {}
      form.excludes = Array.isArray(defaults.excludes) ? defaults.excludes.join('\n') : ''
      form.watchEnabled = false
      form.watchDebounceSeconds = 60
      patch({ form })
    }

    function updateForm(key, value) {
      patch({ form: { ...state.form, [key]: value } })
    }

    function selectJob(id) {
      const saved = (state.data && state.data.settings && state.data.settings.jobs) || []
      const job = saved.find((item) => (item.id || item.jobId) === id)
      if (!job) {
        patch({
          form: {
            ...state.form,
            jobId: '',
            watchEnabled: false,
            watchDebounceSeconds: 60,
          },
        })
        return
      }
      const watch = normalizeWatch(job.watch)
      patch({
        form: {
          ...state.form,
          jobId: job.id || job.jobId,
          name: job.name || '',
          sources: (job.sources || []).join('\n'),
          excludes: (job.excludes || []).join('\n'),
          remoteDir: job.remoteDir || '',
          keep: Number.isInteger(job.keep) && job.keep >= 1 && job.keep <= 365 ? job.keep : 5,
          watchEnabled: watch.enabled,
          watchDebounceSeconds: watch.debounceSeconds,
        },
      })
    }

    async function saveJob(t) {
      const form = state.form
      const name = form.name.trim()
      if (name === '') {
        patch({ error: message(t, new Error(t('error.noJobName'))) })
        return
      }
      const seconds = Number(form.watchDebounceSeconds)
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
        patch({ error: message(t, new Error(t('error.watchRange'))) })
        return
      }
      const sources = lines(form.sources)
      if (sources.length === 0) {
        patch({ error: message(t, new Error(t('error.noSources'))) })
        return
      }
      const settings = (state.data && state.data.settings) || {}
      const jobs = Array.isArray(settings.jobs) ? settings.jobs.map((job) => ({ ...job })) : []
      const selected = form.jobId || ''
      const existing = selected
        ? jobs.find((job) => (job.id || job.jobId) === selected)
        : null
      const jobId = existing ? (existing.id || existing.jobId) : ''
      const next = {
        id: jobId || 'j_' + Date.now().toString(16),
        name,
        enabled: form.watchEnabled === true ? true : (existing ? existing.enabled !== false : true),
        sources,
        excludes: lines(form.excludes),
        remoteDir: form.remoteDir.trim(),
        keep: Number.isInteger(form.keep) && form.keep >= 1 && form.keep <= 365 ? form.keep : 5,
        schedule: normalizeSchedule(existing && existing.schedule),
        watch: { enabled: form.watchEnabled === true, debounceSeconds: seconds },
      }
      const index = existing ? jobs.indexOf(existing) : -1
      if (index >= 0) jobs[index] = next
      else jobs.push(next)
      patch({ busy: 'job-save', error: '' })
      try {
        await request('/settings', { jobs })
        patch({ busy: '', form: { ...state.form, jobId: next.id } })
        flash(t, t('notice.jobSaved'))
        await load(t, true)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    async function setJobWatch(t, job, enabled) {
      const id = job.id || job.jobId
      patch({ busy: 'watch-' + id, error: '' })
      try {
        const settings = (state.data && state.data.settings) || {}
        const jobs = (Array.isArray(settings.jobs) ? settings.jobs : []).map((item) => {
          if ((item.id || item.jobId) !== id) return { ...item }
          const watch = normalizeWatch(item.watch)
          return {
            ...item,
            enabled: enabled === true ? true : item.enabled !== false,
            watch: { ...watch, enabled: enabled === true },
          }
        })
        await request('/settings', { jobs })
        patch({ busy: '' })
        flash(t, t(enabled ? 'notice.watchEnabled' : 'notice.watchDisabled'))
        await load(t, true)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    async function saveSettings(t) {
      patch({ busy: 'settings', error: '' })
      try {
        const form = state.form
        await request('/settings', {
          remote: {
            url: form.url.trim(),
            username: form.username.trim(),
            basePath: form.basePath.trim(),
            trustAllCerts: form.trustAllCerts === true,
          },
        })
        if (form.password !== '') await request('/password', { password: form.password })
        patch({ busy: '', connectionTested: false, form: { ...state.form, password: '' } })
        flash(t, t('notice.saved'))
        await load(t, true)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    async function clearPassword(t) {
      patch({ busy: 'settings', error: '' })
        try {
          await request('/password', { password: '' })
          patch({ busy: '', connectionTested: false, form: { ...state.form, password: '' } })
        flash(t, t('notice.passwordCleared'))
        await load(t, true)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    async function testConnection(t) {
      patch({ busy: 'test', error: '' })
      try {
        const result = await request('/test')
        const ok = result.ok !== false
        patch({ busy: '', connection: ok ? 'connected' : 'failed', testInfo: result, connectionTested: ok })
        if (ok) flash(t, t('notice.tested').replace('{ms}', String(result.latencyMs || 0)))
        else patch({ error: message(t, new Error(result.error || t('conn.failed'))) })
      } catch (error) {
        patch({ busy: '', connection: 'failed', error: message(t, error) })
      }
    }

    function lines(value) {
      return String(value || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    }

    async function startBackup(t, spec) {
      const sources = spec.sources || lines(state.form.sources)
      if (sources.length === 0) {
        patch({ error: message(t, new Error(t('error.noSources'))) })
        return
      }
      patch({ busy: 'backup', error: '' })
      try {
        const name = spec.name !== undefined ? spec.name : state.form.name.trim()
        const job = await request('/backup', {
          name,
          sources,
          excludes: spec.excludes !== undefined ? spec.excludes : lines(state.form.excludes),
          remoteDir: spec.remoteDir !== undefined ? spec.remoteDir : state.form.remoteDir.trim(),
          keep: spec.keep !== undefined ? spec.keep : state.form.keep,
          ...(spec.jobId ? { jobId: spec.jobId } : {}),
        })
        patch({ busy: '' })
        flash(t, t('notice.backupStarted').replace('{name}', name || (job.job && job.job.name) || ''))
        await load(t, true)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    async function deleteJob(t, job) {
      const id = job.id || job.jobId
      patch({ busy: 'job-' + id, error: '' })
      try {
        const settings = (state.data && state.data.settings) || {}
        const jobs = (settings.jobs || []).filter((item) => (item.id || item.jobId) !== id)
        await request('/settings', { jobs })
        patch({ busy: '', confirmJobDelete: '' })
        flash(t, t('notice.jobDeleted'))
        await load(t, true)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    async function mkdir(t) {
      const name = state.mkdirValue.trim()
      if (name === '') {
        patch({ error: message(t, new Error(t('error.noName'))) })
        return
      }
      const base = state.remotePath.replace(/\/+$/, '')
      const target = base + '/' + name.replace(/^\/+/, '')
      patch({ busy: 'mkdir', error: '' })
      try {
        await request('/mkdir', { path: target })
        patch({ busy: '', mkdirOpen: false, mkdirValue: '' })
        flash(t, t('notice.mkdir'))
        await loadRemote(t)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    function readBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : ''
          const comma = result.indexOf(',')
          resolve(comma === -1 ? '' : result.slice(comma + 1))
        }
        reader.readAsDataURL(file)
      })
    }

    async function uploadFile(t, file) {
      if (!file) return
      if (file.size > MAX_UPLOAD_BYTES) {
        patch({ error: message(t, new Error(t('error.tooLarge'))) })
        return
      }
      patch({ busy: 'upload', error: '' })
      try {
        const dataBase64 = await readBase64(file)
        const base = state.remotePath.replace(/\/+$/, '')
        await request('/upload', { path: base, name: file.name, dataBase64 })
        patch({ busy: '' })
        flash(t, t('notice.uploaded').replace('{name}', file.name))
        await loadRemote(t)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    async function deleteRemote(t, entry) {
      patch({ busy: 'remote-' + entry.path, error: '' })
      try {
        await request('/delete', { path: entry.path, recursive: entry.isDir === true })
        patch({ busy: '', confirmDelete: null })
        flash(t, t('notice.deleted').replace('{name}', entry.name))
        await loadRemote(t)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    async function downloadFile(t, entry) {
      patch({ busy: 'download-' + entry.path, error: '' })
      try {
        const result = await request('/download', { remotePath: entry.path })
        if (result && result.file) {
          const link = document.createElement('a')
          link.href = API + '/file?path=' + encodeURIComponent(result.file)
          link.download = result.name || entry.name || 'download'
          document.body.appendChild(link)
          link.click()
          link.remove()
        }
        patch({ busy: '' })
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    function startRestore(t, entry) {
      patch({ restorePath: entry.path, restoreTarget: '', restoreOverwrite: false })
      flash(t, t('notice.notice'))
    }

    async function confirmRestore(t) {
      if (state.restoreTarget.trim() === '') return
      patch({ busy: 'restore', error: '' })
      try {
        await request('/restore', {
          remotePath: state.restorePath,
          targetDir: state.restoreTarget.trim(),
          overwrite: state.restoreOverwrite === true,
        })
        patch({ busy: '', restorePath: '', restoreTarget: '' })
        flash(t, t('notice.restored'))
        await load(t, true)
      } catch (error) {
        patch({ busy: '', error: message(t, error) })
      }
    }

    // ------------------------------------------------------------- artwork

    function Glyph(props) {
      const size = (props && props.size) || 16
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M2 4.5h5l1.2 1.4H14v6.1H2z',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinejoin: 'round',
        }),
        h('path', { d: 'M4.5 9h7', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
      )
    }

    /** The sidebar panel-list row: the shell draws the button, label and state. */
    function PanelIcon(props) {
      const size = (props && props.size) || 18
      return h(Glyph, { size })
    }

    // --------------------------------------------------------------- cards

    function Field(props) {
      const t = props.t
      return h(
        'label',
        { className: 'dbm-field' },
        h('span', { className: 'dbm-field-label' }, t(props.label)),
        props.children,
      )
    }

    function ConnectionCard(props) {
      const t = props.t
      const current = useStore()
      const form = current.form
      return h(
        'section',
        { className: 'dbm-card' },
        h('h2', { className: 'dbm-card-title' }, t('card.connection')),
        h(
          'div',
          { className: 'dbm-grid' },
          h(Field, { key: 'url', t, label: 'field.url' },
            h('input', {
              type: 'text', className: 'dbm-input', value: form.url,
              placeholder: 'https://dav.example.com/dav',
              onChange: (e) => updateForm('url', e.currentTarget.value),
            })),
          h(Field, { key: 'username', t, label: 'field.username' },
            h('input', {
              type: 'text', className: 'dbm-input', value: form.username,
              onChange: (e) => updateForm('username', e.currentTarget.value),
            })),
          h(Field, { key: 'basePath', t, label: 'field.basePath' },
            h('input', {
              type: 'text', className: 'dbm-input', value: form.basePath,
              onChange: (e) => updateForm('basePath', e.currentTarget.value),
            })),
          h(Field, { key: 'password', t, label: 'field.password' },
            h('input', {
              type: 'password', className: 'dbm-input', value: form.password,
              autoComplete: 'new-password',
              onChange: (e) => updateForm('password', e.currentTarget.value),
            })),
        ),
        h(
          'label',
          { className: 'dbm-check' },
          h('input', {
            type: 'checkbox', checked: form.trustAllCerts === true,
            onChange: (e) => updateForm('trustAllCerts', e.currentTarget.checked),
          }),
          h('span', null, t('field.trustAllCerts')),
        ),
        h('p', { className: 'dbm-hint' }, t('hint.password')),
        h(
          'div',
          { className: 'dbm-actions' },
          h('button', {
            type: 'button', className: 'dbm-btn', disabled: current.busy === 'test',
            onClick: () => void testConnection(t),
          }, current.busy === 'test' ? t('conn.testing') : t('btn.test')),
          h('button', {
            type: 'button', className: 'dbm-btn dbm-primary', disabled: current.busy === 'settings',
            onClick: () => void saveSettings(t),
          }, current.busy === 'settings' ? t('busy.saving') : t('btn.save')),
          h('button', {
            type: 'button', className: 'dbm-btn', disabled: current.busy === 'settings',
            onClick: () => void clearPassword(t),
          }, t('field.clearPassword')),
        ),
      )
    }

    function SavedJobRow(props) {
      const t = props.t
      const job = props.job
      const current = useStore()
      const id = job.id || job.jobId
      const busy = current.busy === 'job-' + id
      const watchBusy = current.busy === 'watch-' + id
      const watch = normalizeWatch(job.watch)
      const watcher = watcherOf(id)
      const enabled = job.enabled !== false && watch.enabled
      const statusKey = !enabled
        ? 'watch.state.off'
        : watcher && watcher.error
          ? 'watch.state.error'
          : watcher && watcher.pending === true
            ? 'watch.state.pending'
            : watcher && watcher.watching
              ? 'watch.state.watching'
              : 'watch.state.notWatching'
      const times = []
      if (watcher && watcher.lastChangeAt) times.push(t('watch.lastChange').replace('{time}', new Date(watcher.lastChangeAt).toLocaleString()))
      if (watcher && watcher.lastBackupAt) times.push(t('watch.lastBackup').replace('{time}', new Date(watcher.lastBackupAt).toLocaleString()))
      const confirming = current.confirmJobDelete === id
      return h(
        'div',
        { className: 'dbm-row' },
        h(
          'div',
          { className: 'dbm-row-main' },
          h(
            'div',
            { className: 'dbm-row-title' },
            h('span', { className: 'dbm-name' }, job.name || id),
            h('span', { className: 'dbm-tag' }, t(statusKey)),
          ),
          h('div', { className: 'dbm-hint' }, t('label.sourcesCount').replace('{count}', String((job.sources || []).length))),
          h('div', { className: 'dbm-path' }, String((job.sources || [])[0] || '')),
          h('div', { className: 'dbm-hint' }, t('field.debounceSeconds') + ': ' + String(watch.debounceSeconds) + ' · ' + t('field.autoBackup') + ': ' + (enabled ? t('watch.state.on') : t('watch.state.off'))),
          times.length > 0 && h('div', { className: 'dbm-hint' }, times.join(' · ')),
          watcher && watcher.error && h('div', { className: 'dbm-error' }, watcher.error),
        ),
        h(
          'div',
          { className: 'dbm-row-actions' },
          h('button', {
            type: 'button', className: 'dbm-btn dbm-tiny', disabled: watchBusy,
            onClick: () => void setJobWatch(t, job, !enabled),
          }, watchBusy ? t('busy.watch') : (enabled ? t('btn.autoBackupOff') : t('btn.autoBackupOn'))),
          h('button', {
            type: 'button', className: 'dbm-btn dbm-tiny',
            disabled: current.busy === 'backup',
            onClick: () => void startBackup(t, { jobId: id, name: job.name, sources: job.sources, excludes: job.excludes, remoteDir: job.remoteDir, keep: job.keep, schedule: job.schedule, watch: job.watch }),
          }, t('btn.savedBackup')),
          confirming
            ? h('button', {
              type: 'button', className: 'dbm-btn dbm-tiny dbm-danger', disabled: busy,
              onClick: () => void deleteJob(t, job),
            }, busy ? t('busy.deleting') : t('btn.confirmDelete'))
            : h('button', {
              type: 'button', className: 'dbm-btn dbm-tiny',
              onClick: () => patch({ confirmJobDelete: id }),
            }, t('btn.savedDelete')),
        ),
      )
    }

    function BackupCard(props) {
      const t = props.t
      const current = useStore()
      const data = current.data
      const saved = (data && data.settings && data.settings.jobs) || []
      const form = current.form
      const selectedId = form.jobId || ''
      const dirty = selectedId !== '' && saved.some((job) => {
        if ((job.id || job.jobId) !== selectedId) return false
        return job.name !== form.name
          || (job.sources || []).join('\n') !== form.sources
          || (job.excludes || []).join('\n') !== form.excludes
          || (job.remoteDir || '') !== form.remoteDir
          || (Number.isInteger(job.keep) && job.keep >= 1 && job.keep <= 365 ? job.keep : 5) !== form.keep
          || normalizeWatch(job.watch).enabled !== (form.watchEnabled === true)
          || normalizeWatch(job.watch).debounceSeconds !== form.watchDebounceSeconds
      })
      return h(
        'section',
        { className: 'dbm-card' },
        h('h2', { className: 'dbm-card-title' }, t('card.backup')),
        h(
          'div',
          { className: 'dbm-grid' },
          h(Field, { key: 'select', t, label: 'select.job' },
            h(
              'select',
              {
                className: 'dbm-input', value: selectedId,
                onChange: (e) => {
                  const id = e.currentTarget.value
                  selectJob(id)
                },
              },
              h('option', { value: '' }, t('select.custom')),
              saved.map((job) => h('option', { key: job.id || job.jobId, value: job.id || job.jobId }, job.name || job.id || job.jobId)),
            )),
          h(Field, { key: 'name', t, label: 'field.name' },
            h('input', {
              type: 'text', className: 'dbm-input', value: form.name,
              onChange: (e) => updateForm('name', e.currentTarget.value),
            })),
          h(Field, { key: 'remoteDir', t, label: 'field.remoteDir' },
            h('input', {
              type: 'text', className: 'dbm-input', value: form.remoteDir,
              onChange: (e) => updateForm('remoteDir', e.currentTarget.value),
            })),
          h(Field, { key: 'keep', t, label: 'field.keep' },
            h('input', {
              type: 'number', className: 'dbm-input', min: 1, max: 365, value: form.keep,
              onChange: (e) => updateForm('keep', Number(e.currentTarget.value) || 1),
            })),
          h(Field, { key: 'sources', t, label: 'field.sources' },
            h('textarea', {
              className: 'dbm-input dbm-textarea', rows: 3, value: form.sources,
              placeholder: '/path/to/project',
              onChange: (e) => updateForm('sources', e.currentTarget.value),
            })),
          h(Field, { key: 'excludes', t, label: 'field.excludes' },
            h('textarea', {
              className: 'dbm-input dbm-textarea', rows: 3, value: form.excludes,
              placeholder: 'node_modules\nbuild\ndist\n*.log',
              onChange: (e) => updateForm('excludes', e.currentTarget.value),
            })),
          h(
            'label',
            { className: 'dbm-check' },
            h('input', {
              type: 'checkbox', checked: form.watchEnabled === true,
              onChange: (e) => updateForm('watchEnabled', e.currentTarget.checked),
            }),
            h('span', null, t('field.autoBackup')),
          ),
          h(Field, { key: 'watchDebounceSeconds', t, label: 'field.debounceSeconds' },
            h('input', {
              type: 'number', className: 'dbm-input', min: 1, max: 3600,
              value: form.watchDebounceSeconds,
              onChange: (e) => updateForm('watchDebounceSeconds', Number(e.currentTarget.value) || 1),
            })),
        ),
        h(
          'div',
          { className: 'dbm-actions' },
          h('button', {
            type: 'button', className: 'dbm-btn' + (dirty ? ' dbm-primary' : ''), disabled: current.busy === 'job-save',
            onClick: () => void saveJob(t),
          }, current.busy === 'job-save' ? t('busy.savingJob') : t('btn.saveJob')),
          h('button', {
            type: 'button', className: 'dbm-btn dbm-primary', disabled: current.busy === 'backup',
            onClick: () => void startBackup(t, {}),
          }, current.busy === 'backup' ? t('busy.backing') : t('btn.backup')),
        ),
        h('p', { className: 'dbm-hint' }, t('hint.watch')),
        h('p', { className: 'dbm-hint' }, t('hint.restore')),
        saved.length === 0
          ? h('p', { className: 'dbm-empty' }, t('empty.savedJobs'))
          : h('div', { className: 'dbm-rows' }, saved.map((job) => h(SavedJobRow, { key: job.id || job.jobId, job, t }))),
      )
    }

    function RemoteCard(props) {
      const t = props.t
      const current = useStore()
      const remote = (current.data && current.data.remote) || { entries: [] }
      const entries = Array.isArray(remote.entries) ? [...remote.entries].sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
        return String(a.name).localeCompare(String(b.name))
      }) : []
      const path = current.remotePath || '/'
      const segments = path.split('/').filter(Boolean)
      const breadcrumbs = [h('button', {
        key: 'root', type: 'button', className: 'dbm-btn dbm-tiny',
        onClick: () => void loadRemote(t, '/'),
      }, '/')]
      let prefix = ''
      for (const segment of segments) {
        prefix += '/' + segment
        const target = prefix
        breadcrumbs.push(h('button', {
          key: target, type: 'button', className: 'dbm-btn dbm-tiny',
          onClick: () => void loadRemote(t, target),
        }, segment))
      }
      const fileRef = React.useRef(null)
      return h(
        'section',
        { className: 'dbm-card' },
        h('h2', { className: 'dbm-card-title' }, t('card.remote')),
        h('div', { className: 'dbm-breadcrumbs' }, breadcrumbs),
        h(
          'div',
          { className: 'dbm-actions' },
          h('button', {
            type: 'button', className: 'dbm-btn', disabled: current.busy === 'remote',
            onClick: () => void loadRemote(t),
          }, current.busy === 'remote' ? t('busy.loading') : t('btn.refreshRemote')),
          segments.length > 0 && h('button', {
            type: 'button', className: 'dbm-btn',
            onClick: () => void loadRemote(t, '/' + segments.slice(0, -1).join('/')),
          }, t('btn.back')),
          h('button', {
            type: 'button', className: 'dbm-btn',
            onClick: () => patch({ mkdirOpen: !current.mkdirOpen, mkdirValue: '' }),
          }, t('btn.mkdir')),
          h('button', {
            type: 'button', className: 'dbm-btn', disabled: current.busy === 'upload',
            onClick: () => fileRef.current && fileRef.current.click(),
          }, current.busy === 'upload' ? t('busy.uploading') : t('btn.upload')),
          h('input', {
            ref: fileRef, type: 'file', className: 'dbm-hidden',
            onChange: (e) => {
              const file = e.currentTarget.files && e.currentTarget.files[0]
              e.currentTarget.value = ''
              void uploadFile(t, file)
            },
          }),
        ),
        current.mkdirOpen && h(
          'div',
          { className: 'dbm-restore-form' },
          h('input', {
            type: 'text', className: 'dbm-input', value: current.mkdirValue,
            placeholder: t('field.name'),
            onChange: (e) => patch({ mkdirValue: e.currentTarget.value }),
          }),
          h('button', {
            type: 'button', className: 'dbm-btn dbm-primary', disabled: current.busy === 'mkdir',
            onClick: () => void mkdir(t),
          }, current.busy === 'mkdir' ? t('busy.saving') : t('btn.mkdir')),
          h('button', {
            type: 'button', className: 'dbm-btn',
            onClick: () => patch({ mkdirOpen: false, mkdirValue: '' }),
          }, t('btn.cancel')),
        ),
        h('p', { className: 'dbm-hint' }, t('hint.remote')),
        current.restorePath !== '' && h(
          'div',
          { className: 'dbm-restore-form' },
          h('div', { className: 'dbm-row-title' }, h('strong', null, current.restorePath || '')),
          h(Field, { key: 'targetDir', t, label: 'field.targetDir' },
            h('input', {
              type: 'text', className: 'dbm-input', value: current.restoreTarget,
              onChange: (e) => patch({ restoreTarget: e.currentTarget.value }),
            })),
          h(
            'label',
            { className: 'dbm-check' },
            h('input', {
              type: 'checkbox', checked: current.restoreOverwrite,
              onChange: (e) => patch({ restoreOverwrite: e.currentTarget.checked }),
            }),
            h('span', null, t('field.overwrite')),
          ),
          h('button', {
            type: 'button', className: 'dbm-btn', disabled: current.busy === 'restore' || current.restoreTarget.trim() === '',
            onClick: () => void confirmRestore(t),
          }, current.busy === 'restore' ? t('busy.restoring') : t('btn.restore')),
        ),
        entries.length === 0
          ? h('p', { className: 'dbm-empty' }, t('empty.remote'))
          : h('div', { className: 'dbm-rows' }, entries.map((entry) => {
            const key = entry.path || entry.name
            const busyKey = 'remote-' + key
            const confirming = current.confirmDelete === key
            const actions = []
            if (!entry.isDir) {
              actions.push(h('button', {
                key: 'download', type: 'button', className: 'dbm-btn dbm-tiny', disabled: current.busy === busyKey,
                onClick: () => void downloadFile(t, entry),
              }, t('btn.download')))
              actions.push(h('button', {
                key: 'restore', type: 'button', className: 'dbm-btn dbm-tiny',
                onClick: () => startRestore(t, entry),
              }, t('btn.restoreHere')))
            }
            actions.push(confirming
              ? h('button', {
                key: 'confirm', type: 'button', className: 'dbm-btn dbm-tiny dbm-danger', disabled: current.busy === busyKey,
                onClick: () => void deleteRemote(t, entry),
              }, current.busy === busyKey ? t('busy.deleting') : t('btn.confirmDelete'))
              : h('button', {
                key: 'delete', type: 'button', className: 'dbm-btn dbm-tiny',
                onClick: () => patch({ confirmDelete: key }),
              }, t('btn.delete')))
            if (confirming) actions.push(h('button', {
              key: 'cancel', type: 'button', className: 'dbm-btn dbm-tiny',
              onClick: () => patch({ confirmDelete: null }),
            }, t('btn.cancel')))
            return h(
              'div',
              { className: 'dbm-row', key },
              h(
                'div',
                { className: 'dbm-row-main' },
                h(
                  'div',
                  { className: 'dbm-row-title' },
                  entry.isDir
                    ? h('button', {
                      type: 'button', className: 'dbm-link',
                      onClick: () => void loadRemote(t, entry.path),
                    }, entry.name)
                    : h('span', { className: 'dbm-name' }, entry.name),
                  h('span', { className: 'dbm-tag' }, entry.isDir ? t('label.folder') : t('label.size').replace('{bytes}', String(entry.size || 0))),
                ),
                entry.modified && h('div', { className: 'dbm-hint' }, entry.modified),
              ),
              h('div', { className: 'dbm-row-actions dbm-row-inline' }, actions),
            )
          })),
      )
    }

    function formatElapsed(ms, t) {
      const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000))
      if (seconds < 60) return t('unit.seconds').replace('{n}', String(seconds))
      if (seconds < 3600) return t('unit.minutes').replace('{n}', String(Math.round(seconds / 60)))
      return t('unit.hours').replace('{n}', String(Math.round(seconds / 3600)))
    }

    function JobsCard(props) {
      const t = props.t
      const current = useStore()
      const jobs = (current.data && current.data.jobs) || []
      return h(
        'section',
        { className: 'dbm-card' },
        h('h2', { className: 'dbm-card-title' }, t('card.jobs')),
        jobs.length === 0
          ? h('p', { className: 'dbm-empty' }, t('empty.jobs'))
          : h('div', { className: 'dbm-rows' }, jobs.slice(0, 10).map((job) => {
            const elapsed = job.startedAt && job.finishedAt
              ? new Date(job.finishedAt).getTime() - new Date(job.startedAt).getTime()
              : 0
            const percent = Math.max(0, Math.min(100, Number(job.percent) || 0))
            return h(
              'div',
              { className: 'dbm-row', key: job.id || job.jobId },
              h(
                'div',
                { className: 'dbm-row-main' },
                h(
                  'div',
                  { className: 'dbm-row-title' },
                  h('span', { className: 'dbm-name' }, job.name || job.jobId || job.id),
                  h('span', { className: 'dbm-state dbm-state-' + job.state }, t('state.' + (job.state || 'running'))),
                ),
                h('div', { className: 'dbm-hint' },
                  t('label.files').replace('{count}', String(job.files || 0)) + ' · ' +
                  t('label.size').replace('{bytes}', String(job.bytesOut || 0)) + ' · ' +
                  t('label.elapsed').replace('{ms}', formatElapsed(elapsed, t))),
                job.remotePath && h('div', { className: 'dbm-path' }, job.remotePath),
                job.error && h('div', { className: 'dbm-error' }, job.error),
                job.state === 'running' && h(
                  'div',
                  { className: 'dbm-progress' },
                  h('div', { className: 'dbm-progress-bar', style: { width: percent + '%' } }),
                  h('span', { className: 'dbm-progress-text' }, percent + '%'),
                ),
              ),
            )
          })),
      )
    }

    // ----------------------------------------------------------------- page

    /** Keeps the page subscribed to store updates even when only a timer fires. */
    function StoreWatch() {
      useStore()
      return null
    }

    function BackupPage(props) {
      const t = props.t
      useStore()
      const current = state

      React.useEffect(() => {
        void load(t)
        if (current.data && current.data.remote === undefined) void loadRemote(t, '/')
        return () => {
          stopPolling()
          if (state.noticeTimer !== null) clearTimeout(state.noticeTimer)
          patch({ pollTimer: null, noticeTimer: null })
        }
      }, [])

      React.useEffect(() => {
        if (current.data && current.data.remote === undefined) void loadRemote(t, '/')
      }, [current.data])

      const formLoaded = React.useRef(false)
      React.useEffect(() => {
        if (!formLoaded.current && state.data && state.data.settings) {
          formLoaded.current = true
          applySettings(state.data)
        }
      }, [current.data])

      const badgeClass = 'dbm-badge dbm-badge-' + current.connection
      return h(
        'div',
        { className: 'dbm-page' },
        h(StoreWatch),
        h(
          'header',
          { className: 'dbm-head' },
          h('span', { className: 'dbm-glyph' }, h(Glyph, { size: 20 })),
          h(
            'div',
            { className: 'dbm-head-title' },
            h('h1', null, t('panel.title')),
            h('p', null, t('panel.subtitle')),
          ),
          h('div', { className: 'dbm-grow' }),
          h('span', { className: badgeClass }, t('conn.' + current.connection)),
          h('button', {
            type: 'button', className: 'dbm-btn', disabled: current.loading,
            onClick: () => void load(t), title: t('panel.refresh'),
          }, t('panel.refresh')),
        ),
        h(
          'div',
          { className: 'dbm-body' },
          current.error !== '' && h('div', { className: 'dbm-error', role: 'alert' }, current.error),
          current.notice !== '' && h('div', { className: 'dbm-notice', role: 'status' }, current.notice),
          h(ConnectionCard, { t, key: 'connection' }),
          h(BackupCard, { t, key: 'backup' }),
          h(RemoteCard, { t, key: 'remote' }),
          h(JobsCard, { t, key: 'jobs' }),
        ),
      )
    }

    // ---------------------------------------------------------------- style

    const CSS = [
      '.dbm-page{box-sizing:border-box;height:100%;min-height:0;overflow:auto;padding:20px 20px 40px;color:var(--dsw-alias-label-primary,#1f2328);font:inherit;line-height:1.55}',
      '.dbm-page *{box-sizing:border-box}',
      '.dbm-head{display:flex;align-items:center;gap:12px;min-width:0;flex-wrap:wrap}',
      '.dbm-glyph{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,rgba(31,35,40,.14));background:var(--dsw-alias-bg-layer-2,rgba(31,35,40,.04));color:var(--dsw-alias-brand-primary,#247bbf);flex:none}',
      '.dbm-head-title{min-width:0;flex:1 1 260px}',
      '.dbm-head-title h1{margin:0;font-size:1.15em;font-weight:600;letter-spacing:.01em}',
      '.dbm-head-title p{margin:2px 0 0;font-size:.86em;color:var(--dsw-alias-label-secondary,#6e7781)}',
      '.dbm-grow{flex:1 1 auto;min-width:0}',
      '.dbm-badge{flex:none;font-size:.78em;font-weight:600;padding:2px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,rgba(31,35,40,.16));color:var(--dsw-alias-label-secondary,#57606a)}',
      '.dbm-badge-connected{border-color:var(--dsw-alias-state-success-primary,#2da44e);color:var(--dsw-alias-state-success-primary,#2da44e)}',
      '.dbm-badge-configured{border-color:var(--dsw-alias-brand-primary,#247bbf);color:var(--dsw-alias-brand-primary,#247bbf)}',
      '.dbm-badge-failed{border-color:var(--dsw-alias-state-error-primary,#cf222e);color:var(--dsw-alias-state-error-primary,#cf222e)}',
      '.dbm-body{display:flex;flex-direction:column;gap:14px;padding-top:18px;min-width:0}',
      '.dbm-card{display:flex;flex-direction:column;gap:10px;border:1px solid var(--dsw-alias-border-l1,rgba(31,35,40,.12));border-radius:12px;padding:14px 16px;background:var(--dsw-alias-bg-layer-1,transparent);min-width:0}',
      '.dbm-card-title{margin:0;font-size:.98em;font-weight:600;color:var(--dsw-alias-label-primary,#1f2328)}',
      '.dbm-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}',
      '.dbm-field{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.dbm-field-label{font-size:.82em;font-weight:600;color:var(--dsw-alias-label-secondary,#57606a)}',
      '.dbm-input{appearance:none;width:100%;border:1px solid var(--dsw-alias-border-l1,rgba(31,35,40,.16));border-radius:8px;padding:7px 10px;font:inherit;font-size:.9em;line-height:1.4;background:var(--dsw-alias-bg-layer-2,rgba(31,35,40,.03));color:inherit;min-width:0}',
      '.dbm-input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#247bbf);outline-offset:1px}',
      '.dbm-textarea{resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.84em}',
      '.dbm-check{display:flex;align-items:center;gap:8px;font-size:.88em;color:var(--dsw-alias-label-secondary,#57606a);cursor:pointer}',
      '.dbm-btn{appearance:none;border:1px solid var(--dsw-alias-border-l1,rgba(31,35,40,.16));background:transparent;color:inherit;border-radius:8px;padding:6px 11px;font:inherit;font-size:.88em;line-height:1.4;cursor:pointer;white-space:nowrap;text-align:center}',
      '.dbm-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(31,35,40,.06))}',
      '.dbm-btn:disabled{opacity:.5;cursor:not-allowed}',
      '.dbm-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#247bbf);outline-offset:1px}',
      '.dbm-btn.dbm-tiny{padding:3px 8px;font-size:.8em}',
      '.dbm-btn.dbm-primary{background:var(--dsw-alias-brand-primary,#247bbf);border-color:transparent;color:#fff;font-weight:600}',
      '.dbm-btn.dbm-primary:hover:not(:disabled){filter:brightness(.94)}',
      '.dbm-btn.dbm-danger{border-color:var(--dsw-alias-state-error-primary,#cf222e);color:var(--dsw-alias-state-error-primary,#cf222e)}',
      '.dbm-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
      '.dbm-rows{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.dbm-row{display:flex;gap:12px;align-items:flex-start;border:1px solid var(--dsw-alias-border-l1,rgba(31,35,40,.12));border-radius:12px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1,transparent);min-width:0}',
      '.dbm-row-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px}',
      '.dbm-row-title{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}',
      '.dbm-name{font-weight:600;font-size:.98em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dbm-tag{flex:none;font-size:.72em;font-weight:600;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,rgba(31,35,40,.16));color:var(--dsw-alias-label-secondary,#6e7781)}',
      '.dbm-link{appearance:none;border:0;background:transparent;padding:0;font:inherit;font-size:.98em;font-weight:600;color:var(--dsw-alias-brand-primary,#247bbf);cursor:pointer}',
      '.dbm-row-actions{display:flex;flex-direction:column;gap:6px;flex:none}',
      '.dbm-row-actions.dbm-row-inline{flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:flex-end}',
      '.dbm-breadcrumbs{display:flex;flex-wrap:wrap;gap:4px;align-items:center}',
      '.dbm-restore-form{display:flex;flex-direction:column;gap:8px;border:1px dashed var(--dsw-alias-border-l1,rgba(31,35,40,.2));border-radius:10px;padding:10px 12px;min-width:0}',
      '.dbm-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.76em;line-height:1.5;color:var(--dsw-alias-label-secondary,#6e7781);word-break:break-all}',
      '.dbm-hint{margin:0;font-size:.82em;line-height:1.65;color:var(--dsw-alias-label-secondary,#6e7781);word-break:break-word}',
      '.dbm-empty{padding:12px;border:1px dashed var(--dsw-alias-border-l1,rgba(31,35,40,.2));border-radius:10px;font-size:.86em;color:var(--dsw-alias-label-secondary,#6e7781);line-height:1.65}',
      '.dbm-error{border:1px solid var(--dsw-alias-state-error-primary,#cf222e);color:var(--dsw-alias-state-error-primary,#cf222e);border-radius:10px;padding:9px 12px;font-size:.86em;line-height:1.55;white-space:pre-wrap;word-break:break-word}',
      '.dbm-notice{border:1px solid var(--dsw-alias-state-success-primary,#2da44e);color:var(--dsw-alias-state-success-primary,#2da44e);border-radius:10px;padding:9px 12px;font-size:.86em;line-height:1.55}',
      '.dbm-state{flex:none;font-size:.74em;font-weight:600;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,rgba(31,35,40,.16));color:var(--dsw-alias-label-secondary,#57606a)}',
      '.dbm-state-running{color:var(--dsw-alias-brand-primary,#247bbf);border-color:var(--dsw-alias-brand-primary,#247bbf)}',
      '.dbm-state-done{color:var(--dsw-alias-state-success-primary,#2da44e);border-color:var(--dsw-alias-state-success-primary,#2da44e)}',
      '.dbm-state-failed{color:var(--dsw-alias-state-error-primary,#cf222e);border-color:var(--dsw-alias-state-error-primary,#cf222e)}',
      '.dbm-progress{display:flex;align-items:center;gap:8px;min-width:0}',
      '.dbm-progress-bar{height:6px;border-radius:999px;background:var(--dsw-alias-brand-primary,#247bbf);max-width:100%}',
      '.dbm-progress-text{flex:none;font-size:.76em;color:var(--dsw-alias-label-secondary,#6e7781)}',
      '.dbm-hidden{display:none}',
    ].join('\n')

    function injectStyle() {
      if (typeof document === 'undefined') return () => {}
      if (document.getElementById(STYLE_ID) !== null) return () => {}
      const element = document.createElement('style')
      element.id = STYLE_ID
      element.textContent = CSS
      document.head.appendChild(element)
      return () => {
        element.remove()
      }
    }

    // ---------------------------------------------------------------- apply

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'backup-manager: locale')
      const t = ctx.locale.bind(NS)

      ctx.effect(() => injectStyle(), 'backup-manager: styles')

      ctx.effect(
        () =>
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 16,
                locale: NS,
                label: () => t('panel.title'),
              },
              PanelIcon,
            ),
          ),
        'backup-manager: sidebar row',
      )

      ctx.effect(
        () =>
          ctx.slots.inject('main', () =>
            ctx.slots.register(
              {
                name: 'main',
                key: PANEL_ID,
                locale: NS,
                inject: () => ({ t }),
              },
              BackupPage,
            ),
          ),
        'backup-manager: main page',
      )
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
