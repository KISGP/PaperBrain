import { appendFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const tagPattern = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/

export function validateReleaseVersion(tag, packageJson, packageLock) {
  const match = tagPattern.exec(tag)
  if (!match) {
    throw new Error(`Release tag must match vX.Y.Z or vX.Y.Z-prerelease: ${tag}`)
  }

  const version = tag.slice(1)
  if (packageJson.version !== version) {
    throw new Error(`package.json version ${packageJson.version} does not match tag ${tag}`)
  }

  if (packageLock.version !== version || packageLock.packages?.['']?.version !== version) {
    throw new Error(`package-lock.json version does not match tag ${tag}`)
  }

  return { version, prerelease: match[1] !== undefined }
}

function main() {
  const [tag, root = '.'] = process.argv.slice(2)
  if (!tag) {
    throw new Error('Usage: node release-version.mjs <tag> [project-root]')
  }

  const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
  const packageLock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'))
  const result = validateReleaseVersion(tag, packageJson, packageLock)

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `version=${result.version}\nprerelease=${result.prerelease}\n`,
    )
  }

  console.log(`Validated ${tag} (prerelease=${result.prerelease})`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main()
  }
  catch (error) {
    if (error instanceof Error) {
      console.error(error.message)
    }
    else {
      console.error(error)
    }
    process.exitCode = 1
  }
}
