# devos auto: a run that stops at its budget
# Render: devos record docs/demos/auto.tape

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
Type `export D=$(mktemp -d) && cd $D && git init -q && devos init --existing --yes --quiet >/dev/null 2>&1`
Enter
Sleep 6s
Type `export PS1='$ ' && clear`
Enter
Sleep 500ms
Show

Type `devos auto --quiet --budget tokens=500k,hours=2 "a booking app for a barber shop"`
Sleep 400ms
Enter
Sleep 5s

Hide
Type `clear`
Enter
Sleep 300ms
Show

Type `devos auto --quiet --status`
Sleep 400ms
Enter
Sleep 5s

