import View0 from './CommunityPage.vue'
import View1 from './CommunityQrPage.vue'
import View2 from './CommunityGachaPage.vue'
import View3 from './CommunitySmsPage.vue'
import View4 from './CommunityCalendarPage.vue'
import View5 from './CommunityArchivesPage.vue'
import View6 from './CommunityEndfieldPage.vue'
import { createApp, h, shallowRef, type Component } from 'vue'
import ElementPlus from 'element-plus'
import type { Page } from '@auto-mas/plugin-sdk/web/api'

const views: Record<string, Component> = {
  'builtin:community': View0,
  'builtin:community-qr': View1,
  'builtin:community-gacha': View2,
  'builtin:community-sms': View3,
  'builtin:community-calendar': View4,
  'builtin:community-archives': View5,
  'builtin:community-endfield': View6,
}

type PageContext = { page: Page; refresh: number; changed(): void; navigate(href: string): void }
export function mount(element: HTMLElement, context: PageContext) {
  const state = shallowRef(context)
  const View = views[context.page.view ?? '']
  if (!View) throw new Error('插件客户端不支持当前页面')
  const app = createApp({ render: () => h(View, { page: state.value.page, refresh: state.value.refresh, onChanged: state.value.changed, onNavigate: state.value.navigate }) })
  app.use(ElementPlus)
  const css = document.createElement('link')
  css.rel = 'stylesheet'
  css.href = new URL(/* @vite-ignore */ './style.css', import.meta.url).href
  document.head.append(css)
  app.mount(element)
  return { update(next?: PageContext) { state.value = { ...(next ?? context) } }, dispose() { app.unmount(); css.remove() } }
}
