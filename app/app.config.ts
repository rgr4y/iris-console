export default defineAppConfig({
  ui: {
    skeleton: { base: "iris-shimmer animate-none" },
    colors: {
      primary: 'violet',
      secondary: 'fuchsia',
      neutral: 'mauve'
    },
    icons: {
      arrowDown: 'i-heroicons-arrow-down',
      arrowLeft: 'i-heroicons-arrow-left',
      arrowRight: 'i-heroicons-arrow-right',
      arrowUp: 'i-heroicons-arrow-up',
      caution: 'i-heroicons-exclamation-circle',
      check: 'i-heroicons-check',
      chevronDoubleLeft: 'i-heroicons-chevron-double-left',
      chevronDoubleRight: 'i-heroicons-chevron-double-right',
      chevronDown: 'i-heroicons-chevron-down',
      chevronLeft: 'i-heroicons-chevron-left',
      chevronRight: 'i-heroicons-chevron-right',
      chevronUp: 'i-heroicons-chevron-up',
      close: 'i-heroicons-x-mark',
      copy: 'i-heroicons-clipboard',
      copyCheck: 'i-heroicons-clipboard-document-check',
      dark: 'i-heroicons-moon',
      drag: 'i-heroicons-bars-3',
      edit: 'i-heroicons-pencil',
      ellipsis: 'i-heroicons-ellipsis-horizontal',
      error: 'i-heroicons-x-circle',
      external: 'i-heroicons-arrow-up-right',
      eye: 'i-heroicons-eye',
      eyeOff: 'i-heroicons-eye-slash',
      file: 'i-heroicons-document',
      folder: 'i-heroicons-folder',
      folderOpen: 'i-heroicons-folder-open',
      hash: 'i-heroicons-hashtag',
      info: 'i-heroicons-information-circle',
      light: 'i-heroicons-sun',
      loading: 'i-heroicons-arrow-path',
      menu: 'i-heroicons-bars-3',
      minus: 'i-heroicons-minus',
      panelClose: 'i-heroicons-chevron-left',
      panelOpen: 'i-heroicons-chevron-right',
      plus: 'i-heroicons-plus',
      reload: 'i-heroicons-arrow-uturn-left',
      search: 'i-heroicons-magnifying-glass',
      stop: 'i-heroicons-stop',
      star: 'i-heroicons-star',
      success: 'i-heroicons-check-circle',
      system: 'i-heroicons-computer-desktop',
      tip: 'i-heroicons-light-bulb',
      trash: 'i-heroicons-trash',
      upload: 'i-heroicons-arrow-up-tray',
      warning: 'i-heroicons-exclamation-triangle'
    },
    card: {
      slots: {
        root: 'tint'
      }
    },
    pageCard: {
      slots: {
        root: 'tint'
      }
    },
    button: {
      defaultVariants: {
        variant: 'outline'
      }
    },
    badge: {
      // Status pills are labels, not copyable text.
      slots: {
        base: 'select-none'
      },
      defaultVariants: {
        variant: 'outline'
      }
    },
    // Solid neutral alerts render inverted (white on dark, black on light).
    alert: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    input: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    select: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    textarea: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    selectMenu: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    inputMenu: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    inputNumber: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    inputTags: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    inputDate: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    inputTime: {
      defaultVariants: {
        variant: 'subtle'
      }
    },
    pinInput: {
      defaultVariants: {
        variant: 'subtle'
      }
    }
  }
})