// OpenAgentKit 改动：仅保留按键与指针转换，目标校验及注入由 Mac 宿主管理。
import { setTimeout as delay } from 'node:timers/promises'
const codes = {
  a:0,s:1,d:2,f:3,h:4,g:5,z:6,x:7,c:8,v:9,b:11,q:12,w:13,e:14,r:15,y:16,t:17,
  1:18,2:19,3:20,4:21,6:22,5:23,'=':24,9:25,7:26,'-':27,8:28,0:29,']':30,o:31,u:32,
  '[':33,i:34,p:35,enter:36,l:37,j:38,"'":39,k:40,';':41,'\\':42,',':43,
  '/':44,n:45,m:46,'.':47,tab:48,space:49,'`':50,backspace:51,escape:53,esc:53,
  cmd:55,shift:56,alt:58,ctrl:59,home:115,pageup:116,delete:117,end:119,pagedown:121,
  left:123,right:124,down:125,up:126,f1:122,f2:120,f3:99,f4:118,f5:96,f6:97,
  f7:98,f8:100,f9:101,f10:109,f11:103,f12:111,
}
const flags = { cmd:1<<20, shift:1<<17, alt:1<<19, ctrl:1<<18 }
function keyName(value) {
  if (value === ' ') return 'space'
  if (typeof value !== 'string') throw Error('Expected a key name')
  const name = String(value).trim().toLowerCase().replace(/^arrow/, '').replace(/^return$/, 'enter')
    .replace(/^(?:command|meta|commandorcontrol|⌘)$/, 'cmd').replace(/^option$/, 'alt').replace(/^control$/, 'ctrl')
  if (!Object.hasOwn(codes, name)) throw Error('Unknown key: ' + name)
  return name
}
function actionKeys(action) {
  if (action.op === 'press') return [keyName(action.key)]
  const value = action.keys
  const names = typeof value === 'string' ? value.split('+') : value
  if (!Array.isArray(names) || !names.length || names.length > 6) throw Error('Expected 1–6 keys')
  // Validate the complete chord before pressing even the first modifier.
  return [...new Set(names.map(keyName))]
}

// Kit: classify exactly the keys that will be posted, including alias chords.
// Navigation, selection, scrolling and copying do not create another draft.
function keyboardEffect(action) {
  if (action?.op === 'text' && typeof action.text === 'string' && action.text) {
    return { text: action.text.normalize('NFC') }
  }
  if (action?.op !== 'press' && action?.op !== 'hotkey') return
  const keys = actionKeys(action)
  if (keys.includes('enter')) return { submit: true }
  if (keys.includes('delete') || keys.includes('backspace')) return { erase: true }
  if (keys.includes('cmd') || keys.includes('ctrl')) {
    if (keys.includes('cmd') && (keys.includes('x') || keys.includes('v'))) return { edit: true }
    return
  }
  if (keys.length === 1 && keys[0] === 'space') return { text: ' ' }
  if (keys.length === 1 && keys[0].length === 1) return { text: keys[0] }
  if (keys.some(name => name.length === 1 || name === 'space')) return { edit: true }
}

// 同一控件仅保留最近一次提交和正在输入的草稿。超过上限后不把后缀当作完整内容。
const draftLimit = 16_384
export function keyboardReceipt(action, field, last) {
  const effect = keyboardEffect(action)
  if (!effect) return
  const previous = last && (!last.field || !field || last.field === field) ? last : undefined
  if (effect.submit) {
    if (previous?.submitted || previous?.pending || (previous?.draft && previous.draft === previous.sent)) {
      return { duplicate: true }
    }
    return { reserve: { field, submitted: true, sent: previous?.draft, pending: true } }
  }
  if (effect.text) {
    const part = effect.text
    const draft = previous?.draft === undefined ? '' : previous.draft
    if (action.op === 'text' && (part === previous?.part || part === draft
      || (draft === '' && part === previous?.sent))) return { duplicate: true }
    // 前缀相同的新消息仍可继续输入。分段方式改变时，在提交键前比较完整草稿。
    const joined = draft === null ? null : (draft + part).normalize('NFC')
    const reserve = { field, part, draft: joined, sent: previous?.sent, pending: true }
    if (joined && joined.length > draftLimit) reserve.draft = null
    return { reserve }
  }
  // 刚提交后空输入框上的删除键不能证明出现了新内容。剪贴板和复杂组合键不猜测结果。
  return { clear: !!previous && !(effect.erase && previous.submitted) }
}

function integer(value, low, high) {
  if (!Number.isInteger(value) || value < low || value > high) throw Error('Invalid coordinate or input value')
  return value
}
export function createInput(post, draw = () => {}, cursor = () => null, owner = 'Electron') {
  function move(p) {
    const from = cursor()
    post(1,...p)
    draw({kind:'move', x:p[0], y:p[1], from})
  }
  const held = new Set()
  const mask = () => [...held].reduce((m,k) => m | (flags[k] || 0), 0)
  function key(name, down) {
    if (down) {
      post(6, codes[name], mask() | (flags[name] || 0))
      held.add(name)
    } else {
      held.delete(name)
      post(7, codes[name], mask())
    }
  }
  async function keyboard(a, check) {
    let dispatched = false
    try {
      check()
      if (a.op === 'text') {
        if (typeof a.text !== 'string' || a.text.length > 4000) throw Error('Expected up to 4000 characters')
        for (const [index, chunk] of (a.text.match(/.{1,14}/gsu) || []).entries()) {
          if (index) {
            await delay(4)
            check()
          }
          post(6,0,0,0,0,chunk)
          dispatched = true
          post(7,0,0,0,0,chunk)
        }
        return
      }
      const added = actionKeys(a).filter(k=>!held.has(k))
      try {
        for (const k of added) {
          key(k,true)
          if (!flags[k]) dispatched = true
        }
      } finally { for (const k of added.reverse()) if (held.has(k)) key(k,false) }
    } catch (error) {
      // A rejected first key can be retried. A partial draft or a key-down
      // followed by a failed key-up must remain protected on resume.
      if (!dispatched) error.inputNotSent = true
      throw error
    }
  }
  let drag
  function release() {
    if (drag) post(3, ...drag)
    drag = null
    for (const name of [...held].reverse()) key(name, false)
  }
  async function execute(a, view, valid) {
    if (a.op === 'release') return release()
    // Check in the process posting the event, including when a long
    // drag or text operation resumes. Never cache the launch-time grant.
    const check = () => {
      if (!valid()) throw Error('Computer mode ended')
      if (!post(0)) {
        const error = Error('请在 macOS「系统设置 → 隐私与安全性 → 辅助功能」中允许 ' + owner + ' 控制电脑，然后重新下达指令。')
        error.code = 'input_permission_denied'
        throw error
      }
    }
    if (['text','press','hotkey'].includes(a.op)) return keyboard(a, check)
    check()
    const point = (x,y) => [
      Math.floor(integer(x,0,view.width-1)*view.w/view.width),
      Math.floor(integer(y,0,view.height-1)*view.h/view.height),
    ]
    const button = integer(['left','right','middle'].indexOf(a.button ?? 'left'),0,2)
    switch (a.op) {
      case 'move': return move(point(a.x,a.y))
      case 'click': {
        const p = point(a.x,a.y)
        const count = integer(a.count ?? 1,1,3)
        move(p)
        for (let i=1;i<=count;i++) {
          post(2,...p,button,i)
          post(3,...p,button,i)
        }
        draw({kind:'click', x:p[0], y:p[1]})
        return
      }
      case 'drag': {
        const p = point(a.x,a.y)
        const end = point(a.to_x,a.to_y)
        move(p)
        // 宿主校验失败时会同步释放输入，只保留已成功发送的位置。
        post(2,...p,button,1)
        drag = [...p,button,1]
        try {
          for (let i=1;i<=10;i++) {
            await delay(8)
            check()
            const next = [...p.map((v,j)=>Math.round(v+(end[j]-v)*i/10)),button,1]
            post(4,...next)
            drag = next
            draw({kind:'drag',x:drag[0],y:drag[1]})
          }
        } finally { if (drag) post(3,...drag); drag = null }
        return
      }
      case 'scroll':
        if (a.x != null || a.y != null) move(point(a.x,a.y))
        return post(5,integer(a.dx ?? 0,-5000,5000),integer(a.dy ?? 0,-5000,5000))
      case 'hold': return key(keyName(a.key),true)
      default: throw Error('Unknown desktop action')
    }
  }
  return { execute, release }
}
