/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  safelist: ['btn-primary', 'btn-ember', 'btn-secondary', 'btn-ghost', 'btn-danger', 'btn-sm'],
  theme: {
    extend: {
      colors: {
        forest: { 950: '#0c2a1c', 900: '#12382a', 800: '#1a4a37', 700: '#245f47', 600: '#2f7658' },
        sage: { 50: '#f1f5ee', 100: '#e3ebdc', 200: '#c9d8bf', 300: '#aac0a0', 400: '#8aa682', 500: '#6d8c66' },
        cream: { 50: '#fdfbf5', 100: '#f8f4e8', 200: '#efe8d4' },
        ember: { 400: '#f59a52', 500: '#ee7f2d', 600: '#d96a1a', 700: '#b45414', 800: '#96440f' },
      },
      fontFamily: {
        display: ['"Iowan Old Style"', '"Palatino Linotype"', 'Palatino', 'Georgia', 'serif'],
        sans: ['"Inter"', 'ui-sans-serif', 'system-ui', '-apple-system', '"Segoe UI"', 'Roboto', 'sans-serif'],
      },
      keyframes: {
        fadeUp: { '0%': { opacity: 0, transform: 'translateY(6px)' }, '100%': { opacity: 1, transform: 'none' } },
        pulseRing: { '0%': { transform: 'scale(1)', opacity: 0.6 }, '100%': { transform: 'scale(2.2)', opacity: 0 } },
      },
      animation: { fadeUp: 'fadeUp .35s ease-out both', pulseRing: 'pulseRing 1.6s ease-out infinite' },
    },
  },
  plugins: [],
};
