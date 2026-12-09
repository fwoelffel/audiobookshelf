<template>
  <modals-modal v-model="show" name="rename-items" :processing="processing" :width="1000" :height="'unset'">
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
        <p class="text-xl md:text-3xl text-white truncate">{{ $strings.HeaderRenameFolders }}</p>
      </div>
    </template>

    <div class="w-full rounded-lg bg-bg box-shadow-md overflow-hidden flex flex-col" style="max-height: 80vh">
      <div class="px-4 md:px-6 pt-4 pb-2">
        <form class="flex items-end" @submit.prevent="loadPreview">
          <ui-text-input-with-label v-model="template" :label="$strings.LabelFolderNamingTemplate" :disabled="processing || applied" class="grow" @input="items = null" />
          <ui-btn type="submit" :disabled="processing || applied || !template" small class="ml-2 h-9">{{ $strings.ButtonPreview }}</ui-btn>
        </form>
        <p class="text-xs text-gray-400 pt-1 px-1">{{ $strings.LabelFolderNamingTemplateHelp }}</p>
      </div>

      <div v-if="error" class="px-4 md:px-6 py-2">
        <p class="text-error text-sm">{{ error }}</p>
      </div>

      <template v-else-if="items">
        <div class="px-4 md:px-6 py-2 flex items-center flex-wrap text-sm border-t border-white/10">
          <span v-for="(count, status) in countByStatus" :key="status" class="mr-4">{{ statusText[status] }}: {{ count }}</span>
          <div class="grow" />
          <ui-checkbox v-if="countByStatus.unchanged" v-model="showUnchanged" :label="$strings.LabelShowUnchanged" small checkbox-bg="bg" label-class="pl-2 text-sm" />
        </div>

        <div class="overflow-y-auto px-4 md:px-6 pb-2" style="max-height: 50vh">
          <p v-if="!visibleItems.length" class="text-center text-gray-400 py-8">{{ $strings.MessageNoUpdatesWereNecessary }}</p>
          <table v-else class="w-full text-sm">
            <tbody>
              <tr v-for="item in visibleItems" :key="item.libraryItemId" class="border-b border-white/5">
                <td class="py-2 pr-3 align-top w-28">
                  <span class="text-xs px-1.5 py-0.5 rounded-sm whitespace-nowrap" :class="statusClass[item.status]">{{ statusText[item.status] }}</span>
                </td>
                <td class="py-2 align-top break-all">
                  <p class="font-semibold">{{ item.title }}</p>
                  <p class="font-mono text-xs text-gray-400" :class="{ 'line-through': item.status === 'rename' || item.status === 'renamed' }">{{ item.currentRelPath }}</p>
                  <p v-if="item.newRelPath && item.status !== 'unchanged'" class="font-mono text-xs text-gray-400">→ {{ item.newRelPath }}</p>
                  <p v-if="item.reason" class="text-xs text-warning">{{ item.reason }}</p>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <div v-else-if="processing" class="flex justify-center py-12">
        <ui-loading-indicator />
      </div>

      <div class="flex items-center px-4 md:px-6 py-4 border-t border-white/10">
        <ui-btn type="button" @click="show = false">{{ applied ? $strings.ButtonClose : $strings.ButtonCancel }}</ui-btn>
        <div class="grow" />
        <ui-btn v-if="!applied" color="bg-success" :disabled="processing || !countByStatus.rename" @click="confirmApply">{{ $getString('ButtonRenameCount', [countByStatus.rename || 0]) }}</ui-btn>
      </div>
    </div>
  </modals-modal>
</template>

<script>
export default {
  data() {
    return {
      processing: false,
      template: '',
      items: null,
      error: null,
      applied: false,
      showUnchanged: false
    }
  },
  watch: {
    show(newVal) {
      if (newVal) this.init()
    }
  },
  computed: {
    show: {
      get() {
        return this.$store.state.globals.showRenameItemsModal
      },
      set(val) {
        this.$store.commit('globals/setShowRenameItemsModal', val)
      }
    },
    request() {
      return this.$store.state.globals.renameItemsRequest || {}
    },
    statusText() {
      return {
        rename: this.$strings.LabelRenameStatusRename,
        renamed: this.$strings.LabelRenameStatusRenamed,
        failed: this.$strings.LabelRenameStatusFailed,
        conflict: this.$strings.LabelRenameStatusConflict,
        unsupported: this.$strings.LabelRenameStatusUnsupported,
        unchanged: this.$strings.LabelRenameStatusUnchanged
      }
    },
    statusClass() {
      return {
        rename: 'bg-success/20 text-success',
        renamed: 'bg-success/30 text-success',
        failed: 'bg-error/30 text-error',
        conflict: 'bg-warning/20 text-warning',
        unsupported: 'bg-white/10 text-gray-400',
        unchanged: 'bg-white/10 text-gray-300'
      }
    },
    countByStatus() {
      const counts = {}
      for (const item of this.items || []) counts[item.status] = (counts[item.status] || 0) + 1
      return counts
    },
    visibleItems() {
      const order = Object.keys(this.statusText)
      return (this.items || []).filter((item) => this.showUnchanged || item.status !== 'unchanged').sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || (a.title || '').localeCompare(b.title || ''))
    }
  },
  methods: {
    init() {
      this.template = ''
      this.items = null
      this.error = null
      this.applied = false
      this.showUnchanged = false
      this.loadPreview()
    },
    async loadPreview() {
      this.processing = true
      this.error = null
      try {
        // The first preview uses the library template
        const data = await this.$axios.$post(`/api/libraries/${this.request.libraryId}/rename`, { libraryItemIds: this.request.libraryItemIds, template: this.template || undefined, preview: true })
        this.items = data.items
        this.template = data.template
      } catch (error) {
        console.error('Failed to preview rename', error)
        this.error = error.response?.data || this.$strings.ToastFailedToLoadData
      } finally {
        this.processing = false
      }
    },
    confirmApply() {
      this.$store.commit('globals/setConfirmPrompt', {
        message: this.$getString('MessageConfirmRenameFolders', [this.countByStatus.rename]),
        persistent: true,
        type: 'yesNo',
        callback: (confirmed) => {
          if (confirmed) this.apply()
        }
      })
    },
    async apply() {
      this.processing = true
      try {
        // Only send the items planned for renaming, the server plans them again before moving anything
        const libraryItemIds = this.items.filter((item) => item.status === 'rename').map((item) => item.libraryItemId)
        const data = await this.$axios.$post(`/api/libraries/${this.request.libraryId}/rename`, { libraryItemIds, template: this.template })
        this.items = data.items
        this.applied = true
      } catch (error) {
        console.error('Failed to rename', error)
        this.$toast.error(error.response?.data || this.$strings.ToastRenameFailed)
      } finally {
        this.processing = false
      }
    }
  }
}
</script>
