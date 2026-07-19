import { createRouter, createWebHashHistory } from 'vue-router'

const routes = [
  { path: '/', name: 'DeviceList', component: () => import('@/views/DeviceList.vue') },
  { path: '/deploy', name: 'Deploy', component: () => import('@/views/Deploy.vue') },
  { path: '/:pathMatch(.*)*', redirect: '/' }
]

export default createRouter({
  history: createWebHashHistory(),
  routes
})
