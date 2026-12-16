/** SiteWatch mark: an S-shaped frame around an eye. Uses currentColor so it follows the theme. */
export function LogoMark({ size = 24 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="277 277 469 469" aria-hidden="true" focusable="false">
      <path d="M453 277H746V629L629 746H277V453Z M478 334H688V454H600L688 543V604L604 688H334V570H423L334 480Z" fill="currentColor" fillRule="evenodd" />
      <path d="M405 512C450 419 572 419 617 512C572 605 450 605 405 512Z M465 511a46 46 0 1 0 92 0a46 46 0 1 0 -92 0Z" fill="currentColor" fillRule="evenodd" />
      <circle cx="535" cy="488" r="23" fill="currentColor" />
    </svg>
  )
}

/** Mark plus the two-line wordmark, as on the SiteWatch logo. */
export function Logo({ size = 24, stacked = false }: { size?: number; stacked?: boolean }) {
  return (
    <>
      <LogoMark size={size} />
      {stacked ? <span className="wordmark-stacked">Site<br />Watch</span> : <span className="wordmark">SiteWatch</span>}
    </>
  )
}
