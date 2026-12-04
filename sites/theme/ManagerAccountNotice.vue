<script setup>
import { computed } from 'vue';
import { useData } from 'vitepress';
defineProps({ compact: Boolean });
const { theme } = useData();
// The wording lives in each site's site.json: the two sites stay separate from
// 0.2.27, so neither site's bundle may carry the other's account name.
const site = computed(() => theme.value.studio?.site || {});
const notice = computed(() => site.value.manager_account_notice);
const historical = computed(() => site.value.id === 'sub2api');
</script>
<template>
  <aside v-if="notice" class="manager-account-notice" :class="{ 'is-history': historical, 'is-compact': compact }" role="note">
    <strong>{{ notice.title }}</strong>
    <p>{{ notice.lead }}</p>
    <p v-if="!compact">{{ notice.detail }}</p>
  </aside>
</template>
<style scoped>
.manager-account-notice {
  margin: 18px 0;
  padding: 16px 18px;
  border-left: 3px solid #8eafc7;
  background: #edf3f9;
  border-radius: 0 8px 8px 0;
  color: #294967;
  font-size: 14px;
  line-height: 1.8;
}
.manager-account-notice strong {
  display: block;
  font-size: 15px;
}
.manager-account-notice p {
  margin: 5px 0 0;
}
.manager-account-notice.is-history {
  border-left-color: #bb9148;
  background: #fbf4e4;
  color: #6b5125;
}
.manager-account-notice.is-compact {
  font-size: 13px;
  padding: 12px 16px;
}
.manager-account-notice.is-compact strong {
  font-size: 14px;
}
</style>
