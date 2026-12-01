<script setup lang="ts">
import LaunchBanner from './components/site/LaunchBanner.vue'
import SiteFooter from './components/site/SiteFooter.vue'
import SiteNav from './components/site/SiteNav.vue'
</script>

<template>
  <LaunchBanner />
  <SiteNav />
  <router-view />
  <SiteFooter />
</template>
