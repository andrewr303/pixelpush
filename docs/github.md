# GitHub issues and linked repositories

## Connect GitHub

1. In the Pixelpush side panel, open **Settings → GitHub → Create a fine-grained token**.
2. In GitHub, choose the resource owner and select the repositories to connect. The link preselects **Contents: Read-only** and **Issues: Read and write**. GitHub grants read-only Metadata access automatically. If your organization requires approval, wait for approval before using private repositories.
3. Copy the token, choose **Add GitHub account** in Pixelpush, and paste it into **GitHub personal access token**. Add a label to distinguish tokens for different organizations or repository sets.

Choose **Remove** on the account and confirm **Disconnect account** to remove a credential from this browser. Manage expiry and revocation in GitHub. The token stays in the current Chrome profile and is sent to the GitHub API when you use the connection. [GitHub token setup and permissions](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#pre-filling-fine-grained-personal-access-token-details-using-url-parameters)

## Link an app or dev server

1. In **Settings → Site links**, choose **Add site link**.
2. Enter an HTTP or HTTPS URL. Use an origin such as `https://app.example.com` for the whole site or a path such as `http://localhost:3000/admin` for one part of it. Scheme, hostname, and port must match. When several links match, Pixelpush uses the longest path match.
3. Select **GitHub repository**, choose a connected account and repository, and optionally set a branch, tag, or commit. Or select **Local folder** and choose the checkout in Chrome’s folder picker. You can link another URL to the same source by adding another site link.

Use **Browse files** to navigate folders, preview supported text files, and select files for AI context. Local links store a directory handle with read-only access. If Chrome asks again after a restart, reopen **Browse files** and choose **Grant folder access**.

## File an issue

Open **Issue → GitHub** to browse open or closed issues and create a new one. A matching GitHub site link preselects its repository. You can also choose any repository available to your selected GitHub token. Review the repository, title, and description before choosing **Create GitHub issue**.

For a page with a GitHub site link, quick capture and the full composer offer **File to → GitHub**. GitHub capture issues include the capture details as Markdown. The screenshot stays in the composer for preview and AI drafting.

## Use repository files with AI

1. Open **Browse files** for the site link. Select up to five text files, then choose **Save context files**.
2. In the GitHub Issue tab or capture composer, opt in to sending the selected files when you draft or rewrite with AI. Review the listed filenames before using the action.

Pixelpush reads bounded excerpts from the selected files and sends them to the AI provider you configured. It filters common secret files and recognizable credential text. Review the content you select before sharing it. The file excerpts are used as model context, and Pixelpush does not attach their raw contents to the GitHub issue.
