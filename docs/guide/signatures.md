# Email signatures

Design one signature, fill it with each person's own details, get it approved, and roll it out to Gmail and Outlook. Marketers can design signatures. Only brand admins and super admins can see staff details and roll out.

![A signature design filled in with one person's details](../../apps/web/public/help-images/signature.png)

> **Try it on test accounts first.** Rollout has been tested with stand-ins for Gmail and Outlook, not yet with real company accounts. Start with two or three test mailboxes.

## 1. Bring people in

Open **Signatures**, then **People**, and choose **Update people**. Use your HR system or company directory, upload a CSV file, or add someone by hand. You'll see what would change before anything is saved.

These people don't become Galley users. Galley asks only for work details, never pay or birthdays.

## 2. Design it

1. On **Designs**, choose **New signature**.
2. Select **Add a part** to add a name, logo, link, banner or legal text.
3. Use the arrows to flip through real people. Look for long names and missing phone numbers.

If someone has no phone number, that whole line disappears. You can also show a part only in certain countries, or only between two dates.

### What replies carry

Replies carry the whole signature unless you give them a shorter one. In the design, under **Replies, colleagues and banners**, choose **A short one** and edit it like any other part. Leave **Legal text** on if your replies need it. This works in Outlook. Gmail adds the signature to new messages only.

In the same place you can leave banners or legal text out of mail that goes only to colleagues, and add short lines people switch on themselves, such as a conference they'll be at.

## 3. Get it approved

It goes through the same checks and approval steps as a campaign. See [Checks and release](checks-and-release.md).

## 4. Decide who gets which

On **Assignment**, choose **Add rule**. You can use department, office, country and more. Rules are read from the top, and the first match wins. Finish with a rule that has nothing filled in, so nobody is left out.

## 5. Roll it out

![The Rollout page, with Gmail and Outlook side by side](../../apps/web/public/help-images/rollout.png)

1. Add a few people to the pilot group from **People**. Include someone from each mail system you use.
2. On **Rollout**, send to the pilot group.
3. Ask them to write a new message and check how it looks.
4. When they're happy, choose **Send to everyone**.

| | Gmail | Outlook |
|---|---|---|
| How it gets there | Galley writes it into the person's settings | An add-in inserts it in each new message |
| When details change | At your next rollout | From the next message |
| When a part's last day passes | It stays until your next rollout | It stops from the next message |

An IT admin has to connect each mail system once. Send them the [technical setup guide](../SIGNATURES.md).

## Add a banner

A banner is a picture with a link, such as an event, that Outlook shows in signatures for a while.

1. On **Banners**, choose **New banner**. Pick the library, picture, link, dates and who carries it.
2. Choose **Ask for approval**. The people who approve that library's signatures sign it in turn. You can't approve your own.
3. In the signature's design, turn on **Show running banners** under **Replies, colleagues and banners**. That is part of the design, so it needs approval too, but only once.

From then on banners start and stop by themselves. A **Second version** goes to half of the people, so you can compare the two. Gmail keeps the signature it was given, so it never shows banners.

## Keep it up to date

On **Rollout**, under **Keep it up to date**, turn on **Compare on a schedule**. Galley then checks your people systems for changes and Gmail for signatures people changed by hand. Changes wait for you under **People**. Nobody changes until you apply them.

**Send new signatures by itself** goes further: approved signatures go to people whose own is missing or out of date. It leaves alone anyone whose earlier signature you put back or who changed theirs.

## Undo a rollout

- **Gmail:** **Put earlier signatures back** restores what people had. If someone has written their own since, theirs is left alone.
- **Outlook:** **Stop offering to everyone** turns it off. Outlook's own signature returns.

## No mail connection yet?

You can still use signatures. In **People**, make personal links and send each person theirs. They copy and paste their own signature, with no Galley account needed. Point them to [Your email signature](my-signature.md).
