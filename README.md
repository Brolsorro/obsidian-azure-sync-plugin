\# Azure DevOps Integration for Obsidian

Полная интеграция Azure DevOps с Obsidian. Получайте задачи и создавайте Kanban доски.

## Установка

1. Скопируйте всю папку плагина в: `{vault}/.obsidian/plugins/azure-devops-integration/`
2. Перезагрузите Obsidian
3. Включите плагин в настройках
4. Настройте подключение к Azure DevOps

## Настройка

### 1. Получение PAT токена
- Azure DevOps → User Settings → Personal Access Tokens
- Права: Work Items (Read), Iterations (Read)

### 2. Настройки плагина
- **Organization**: Имя организации
- **Project**: Имя проекта  
- **Team**: Имя команды
- **PAT**: Ваш токен

## Использование

### Вставка задач:
````markdown
```azure-tasks
iteration: current
workItemTypes: User Story
assignedTo: "John Doe"
format: minimal
```
````

### Параметры:
- `iteration`: current (или имя итерации)
- `workItemTypes`: User Story, Task, Bug
- `assignedTo`: исполнитель
- `format`: detailed, simple, minimal
- `showOnlyActive`: true/false

### Команды:
- Вставить задачи текущей итерации
- Создать Kanban доску из итерации
- Обновить все задачи
- Тест подключения

## Kanban интеграция

Задачи автоматически адаптируются под стиль Kanban досок. User Stories выделяются синей полосой.

## Сборка

```bash
npm install
npm run build
```

## Лицензия

MIT
```

---

**Теперь просто:**

1. Создай папку `azure-devops-integration` в `.obsidian/plugins/`
2. Скопируй все 8 файлов в эту папку
3. Перезагрузи Obsidian и включи плагин
4. Настрой подключение в настройках плагина
5. Используй в Kanban досках!

Всё готово! 🚀