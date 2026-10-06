import type { Preview } from '@storybook/react-vite'
import "../src/index.css"
import { Toaster } from "../src/components/ui/sonner"

const preview: Preview = {
  decorators: [
    (Story, context) => {
      const isDarkMode = context.globals.backgrounds?.value === "#141414"

      if (typeof document !== "undefined") {
        document.documentElement.classList.toggle("dark", isDarkMode)
      }

      return (
        <>
          <Story />
          {/*
            Rendered in the preview iframe, not portaled to the parent
            document: a toast that lands outside the iframe cannot be
            inspected, which is how the Sonner reset went unverified.
          */}
          <Toaster />
        </>
      )
    },
  ],
  parameters: {
    backgrounds: {
      default: "light",
      values: [
        { name: "light", value: "#fcfcfc" },
        { name: "dark", value: "#141414" },
      ],
    },
    controls: {
      matchers: {
       color: /(background|color)$/i,
       date: /Date$/i,
      },
    },

    a11y: {
      test: 'todo'
    }
  },
};

export default preview;
