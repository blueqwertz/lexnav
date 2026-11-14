// Vite ?raw imports (docs/legal/*.md)
declare module '*?raw' {
  const text: string
  export default text
}
