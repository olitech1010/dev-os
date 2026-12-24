# devos setup: the whole workflow in one command
# Render: devos record docs/demos/setup.tape

Set Shell "bash"
Set FontSize 20
Set Width 1000
Set Height 760
Set Padding 24
Set Framerate 15
Set TypingSpeed 45ms
Set Theme "Catppuccin Mocha"
Set WindowBar Colorful

Hide
Type `export D=$(mktemp -d) && cd $D && git init -q`
Enter
Sleep 6s
Type `export PS1='$ ' && clear`
Enter
Sleep 500ms
Show

Type `devos init --existing --yes --quiet`
Sleep 400ms
Enter
Sleep 5s

Type `devos status`
Sleep 400ms
Enter
Sleep 5s

